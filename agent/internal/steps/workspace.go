package steps

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
)

// maxFiles bounds the files of a workspace made from a checkout.
const maxFiles = 200_000

// WorkspaceSource says where the code of a workspace comes from: a checkout kept on this server, or the archive of a
// commit downloaded from an allowed host.
type WorkspaceSource struct {
	// Dir is a checkout kept on this server (model.Source.Dir). When set, Archive is not used.
	Dir string
	// Archive is the short-lived URL of the archive of the commit and its token.
	Archive build.Source
	// Hosts are the hosts the archive may come from. Default: model.DefaultSourceHosts.
	Hosts []string
	// MaxSourceBytes is the largest accepted archive; what it and a checkout may unpack to is build.UnpackedLimit of it.
	// Default: model.DefaultBuildMaxSource.
	MaxSourceBytes int64
}

// Workspaces makes the directories that steps run in, under <data dir>/workspaces: the code of a commit, to be built,
// tested and published from.
type Workspaces struct{ root string }

// NewWorkspaces returns the workspaces of an agent whose data directory is dataDir.
func NewWorkspaces(dataDir string) *Workspaces {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		abs = dataDir
	}
	return &Workspaces{root: filepath.Join(abs, "workspaces")}
}

// Create puts the code of the source into a new directory named after id (a deployment or a run) and returns it. A
// failure leaves nothing behind. The caller removes the workspace with Remove when it is done with it.
func (w *Workspaces) Create(ctx context.Context, id string, src WorkspaceSource) (string, error) {
	if !plainName(id) {
		return "", fmt.Errorf("%q is not a workspace id", id)
	}
	hosts, maxSource := src.Hosts, src.MaxSourceBytes
	if len(hosts) == 0 {
		hosts = model.DefaultSourceHosts()
	}
	if maxSource <= 0 {
		maxSource = model.DefaultBuildMaxSource
	}
	if src.Dir == "" {
		if src.Archive.URL == "" {
			return "", errors.New("the workspace has no source: a checkout or an archive is needed")
		}
		// A source that could never be fetched is refused before anything is made.
		if err := build.ValidateSource(src.Archive, hosts); err != nil {
			return "", err
		}
	}
	if err := os.MkdirAll(w.root, 0o700); err != nil {
		return "", fmt.Errorf("make the workspaces directory: %w", err)
	}
	dir := filepath.Join(w.root, id)
	if err := os.Mkdir(dir, 0o755); err != nil {
		return "", fmt.Errorf("make the workspace: %w", err)
	}
	var err error
	if src.Dir != "" {
		err = copyTree(src.Dir, dir, build.UnpackedLimit(maxSource))
	} else {
		err = fetchArchive(ctx, src.Archive, hosts, maxSource, dir)
	}
	if err != nil {
		os.RemoveAll(dir)
		return "", err
	}
	return dir, nil
}

// Remove deletes the workspace of id. A workspace that is not there is not an error.
func (w *Workspaces) Remove(id string) error {
	if !plainName(id) {
		return fmt.Errorf("%q is not a workspace id", id)
	}
	return os.RemoveAll(filepath.Join(w.root, id))
}

// Purge deletes every workspace: the ones a crashed agent left behind. Call it once at startup, before steps run.
func (w *Workspaces) Purge() error { return os.RemoveAll(w.root) }

// fetchArchive downloads the archive and unpacks the repository into dir.
func fetchArchive(ctx context.Context, src build.Source, hosts []string, maxSource int64, dir string) error {
	pr, pw := io.Pipe()
	go func() {
		pw.CloseWithError(build.FetchTree(ctx, src, hosts, maxSource, build.UnpackedLimit(maxSource), pw))
	}()
	err := untar(pr, dir)
	pr.CloseWithError(err) // a failed unpack stops the download
	return err
}

// untar unpacks a tar made by build.FetchTree (already checked: no absolute or escaping name, no device, links that stay
// inside) into dir. It checks again what it writes, because it is the one that touches the disk: every name stays under
// dir, and nothing is written through a symlink.
func untar(r io.Reader, dir string) error {
	tr := tar.NewReader(r)
	made := map[string]bool{}
	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		name := path.Clean(strings.TrimSuffix(hdr.Name, "/"))
		if name == "." || name == ".." || strings.HasPrefix(name, "../") || path.IsAbs(name) {
			return fmt.Errorf("the source has an entry outside the workspace: %q", hdr.Name)
		}
		dst := filepath.Join(dir, filepath.FromSlash(name))
		if err := ensureParent(dir, dst, made); err != nil {
			return err
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dst, 0o755); err != nil {
				return err
			}
			made[dst] = true
		case tar.TypeReg:
			if err := writeFile(dst, tr, fs.FileMode(hdr.Mode&0o777)); err != nil {
				return err
			}
		case tar.TypeSymlink:
			if err := checkLinkInside(name, hdr.Linkname); err != nil {
				return err
			}
			if err := os.Symlink(hdr.Linkname, dst); err != nil {
				return err
			}
		case tar.TypeLink:
			target := filepath.Join(dir, filepath.FromSlash(path.Clean(hdr.Linkname)))
			if rel, err := filepath.Rel(dir, target); err != nil || !filepath.IsLocal(rel) {
				return fmt.Errorf("the source has a link outside the workspace: %q", hdr.Name)
			}
			if err := os.Link(target, dst); err != nil {
				return err
			}
		default:
			return fmt.Errorf("the source has a file of a kind a workspace does not take: %q", hdr.Name)
		}
	}
}

// ensureParent creates the parent directories of dst and refuses one that is a symlink (an entry below a link would be
// written through it).
func ensureParent(root, dst string, made map[string]bool) error {
	parent := filepath.Dir(dst)
	if made[parent] || parent == root {
		return nil
	}
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	rel, err := filepath.Rel(root, parent)
	if err != nil {
		return err
	}
	cur := root
	for _, el := range strings.Split(rel, string(filepath.Separator)) {
		cur = filepath.Join(cur, el)
		if fi, err := os.Lstat(cur); err != nil || fi.Mode()&os.ModeSymlink != 0 {
			return fmt.Errorf("an entry lies below a symlink: %q", dst)
		}
		made[cur] = true
	}
	return nil
}

// writeFile creates dst, which must not exist, with what r holds. The owner can always read what was unpacked.
func writeFile(dst string, r io.Reader, mode fs.FileMode) error {
	if mode&0o400 == 0 {
		mode |= 0o600
	}
	f, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode.Perm())
	if err != nil {
		return err
	}
	_, cerr := io.Copy(f, r)
	if err := f.Close(); cerr == nil {
		cerr = err
	}
	return cerr
}

// copyTree copies a checkout kept on this server into dir, without its .git directory: regular files, directories, and the
// symlinks that stay inside the tree. It stops at the limits of a workspace.
func copyTree(src, dir string, maxBytes int64) error {
	var files int
	var total int64
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		if rel == ".git" || strings.HasPrefix(rel, ".git"+string(filepath.Separator)) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if files++; files > maxFiles {
			return fmt.Errorf("the source dir has more than %d files", maxFiles)
		}
		dst := filepath.Join(dir, rel)
		fi, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			return os.MkdirAll(dst, 0o755)
		case fi.Mode()&fs.ModeSymlink != 0:
			target, err := os.Readlink(p)
			if err != nil {
				return err
			}
			if err := checkLinkInside(filepath.ToSlash(rel), target); err != nil {
				return err
			}
			return os.Symlink(target, dst)
		case fi.Mode().IsRegular():
			if total += fi.Size(); total > maxBytes {
				return fmt.Errorf("the source dir is larger than %d bytes", maxBytes)
			}
			in, err := os.Open(p)
			if err != nil {
				return err
			}
			defer in.Close()
			return writeFile(dst, in, fi.Mode().Perm())
		default:
			return fmt.Errorf("the source dir has a file of a kind a workspace does not take: %q", rel)
		}
	})
}

// checkLinkInside refuses a symlink whose target is absolute or resolves outside the tree. rel is the link's own path.
func checkLinkInside(rel, target string) error {
	if target == "" || path.IsAbs(target) || strings.ContainsRune(target, 0) {
		return fmt.Errorf("the symlink %q points to %q, which is not inside the tree", rel, target)
	}
	resolved := path.Join(path.Dir(rel), target)
	if resolved == ".." || strings.HasPrefix(resolved, "../") {
		return fmt.Errorf("the symlink %q points outside the tree", rel)
	}
	return nil
}
