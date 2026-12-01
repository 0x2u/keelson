package deploy

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// siteStagingMark starts the name of the directory an import extracts into before it takes its place. It is the same
// mark copyVersion and steps.PublishVersion use for their staging, so that Versions ignores it and Sweep removes it.
const siteStagingMark = ".stage-"

// Export streams the files of the version as a tar archive of paths relative to the version directory. Only a version
// this server published or received can be exported.
func (s *siteActivator) Export(ctx context.Context, in Instance, version string) (io.ReadCloser, error) {
	if !versionIDPattern.MatchString(version) {
		return nil, fmt.Errorf("%w: %q is not a version id", ErrInvalidTarget, version)
	}
	known, err := s.e.st.BuiltHere(ctx, in.Ref, version)
	if err != nil {
		return nil, err
	}
	root := filepath.Join(s.dir(in), version)
	if !known || !isDir(root) {
		return nil, ErrNoVersion
	}
	pr, pw := io.Pipe()
	go func() { pw.CloseWithError(writeTree(ctx, root, pw)) }()
	return pr, nil
}

// writeTree writes the directories and regular files under root as a tar archive. A link or anything else is an error:
// a version never holds one, and an archive that carried it would be refused by the receiver.
func writeTree(ctx context.Context, root string, w io.Writer) error {
	tw := tar.NewWriter(w)
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		rel, err := filepath.Rel(root, path)
		if err != nil || rel == "." {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.IsDir() && !info.Mode().IsRegular() {
			return fmt.Errorf("%s is neither a file nor a directory", rel)
		}
		h, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return err
		}
		h.Name = filepath.ToSlash(rel)
		if info.IsDir() {
			h.Name += "/"
		}
		h.Uid, h.Gid, h.Uname, h.Gname = 0, 0, "", ""
		if err := tw.WriteHeader(h); err != nil || info.IsDir() {
			return err
		}
		f, err := os.Open(path)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(tw, f)
		return err
	})
	if err != nil {
		return err
	}
	return tw.Close()
}

// Import extracts the archive as the directory of the version. It is extracted under a staging name and renamed, so the
// version appears whole or not at all. The archive is untrusted: entries that are not plain files and directories,
// names that leave the version, and an extracted size above the import limit are refused.
func (s *siteActivator) Import(_ context.Context, in Instance, version string, file io.ReadSeeker) error {
	if !versionIDPattern.MatchString(version) {
		return fmt.Errorf("%w: %q is not a version id", ErrInvalidTarget, version)
	}
	dir := s.dir(in)
	final := filepath.Join(dir, version)
	if _, err := os.Lstat(final); err == nil {
		return fmt.Errorf("%w: version %s of %s is already on this server", ErrInvalidTarget, version, in.Ref)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(dir, siteStagingMark+"*")
	if err != nil {
		return err
	}
	if err := extractTree(file, stage); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if err := os.Chmod(stage, 0o755); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if err := os.Rename(stage, final); err != nil {
		os.RemoveAll(stage)
		return err
	}
	return nil
}

// extractTree writes the archive under root.
func extractTree(r io.Reader, root string) error {
	tr := tar.NewReader(r)
	var total int64
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%w: %v", ErrBadArchive, err)
		}
		name := strings.TrimSuffix(h.Name, "/")
		if name == "" || name == "." {
			continue
		}
		if !filepath.IsLocal(filepath.FromSlash(name)) || strings.Contains(name, "\\") {
			return fmt.Errorf("%w: the entry %q leaves the version", ErrBadArchive, h.Name)
		}
		out := filepath.Join(root, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(out, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			total += h.Size
			if h.Size < 0 || total > maxImportBytes {
				return ErrArchiveTooLarge
			}
			if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
				return err
			}
			f, err := os.OpenFile(out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, os.FileMode(h.Mode&0o777)|0o400)
			if err != nil {
				return fmt.Errorf("%w: %v", ErrBadArchive, err)
			}
			_, err = io.Copy(f, tr)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return fmt.Errorf("%w: %v", ErrBadArchive, err)
			}
		default:
			return fmt.Errorf("%w: the entry %q is neither a file nor a directory", ErrBadArchive, h.Name)
		}
	}
}

// Sweep removes the staging directories a crash left in the versions directory of the service.
func (s *siteActivator) Sweep(_ context.Context, in Instance) error {
	dir := s.dir(in)
	entries, err := os.ReadDir(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		n := e.Name()
		if e.IsDir() && (strings.HasPrefix(n, siteStagingMark) || strings.HasPrefix(n, ".staging-") || strings.HasPrefix(n, ".link-")) {
			if err := os.RemoveAll(filepath.Join(dir, n)); err != nil {
				return err
			}
		}
	}
	return nil
}
