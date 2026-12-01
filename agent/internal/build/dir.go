package build

import (
	"archive/tar"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/0x2u/keelson/agent/internal/docker"
)

// DirRequest is the build of an image from a directory that is already on this server: the image of a step
// (`image: {build: Dockerfile}`), made from the workspace the steps run in.
type DirRequest struct {
	// Tag is the reference the image gets.
	Tag string
	// Dir is the build context.
	Dir string
	// Dockerfile is the path of the Dockerfile inside Dir.
	Dockerfile string
	Target     string
	Args       map[string]string
	// Labels are put on the image.
	Labels      map[string]string
	MemoryBytes int64
	CPUs        float64
	Network     string
}

// BuildDir builds an image from a directory. The caller holds a slot (Acquire). The output is bounded and the values of
// the arguments are removed from it, as in Build. A symlink that leaves the directory is refused.
func (b *Builder) BuildDir(ctx context.Context, req DirRequest, emit Emit) error {
	secrets := scrubbed(req.Args)
	say := func(level, msg string) { emit(level, scrub(msg, secrets)) }
	if fi, err := os.Lstat(filepath.Join(req.Dir, filepath.FromSlash(req.Dockerfile))); err != nil || !fi.Mode().IsRegular() {
		return fmt.Errorf("the Dockerfile %s is not in the build context", req.Dockerfile)
	}
	say("info", BuildingLine(req.Tag))
	log := newOutput(say)
	defer log.finish()
	err := b.run(ctx, b.eng, docker.BuildOptions{
		Tag: req.Tag, Dockerfile: req.Dockerfile, Target: req.Target, Args: req.Args, Labels: req.Labels,
		MemoryBytes: req.MemoryBytes, CPUs: req.CPUs, Network: req.Network,
	}, func(w io.Writer) error { return tarDir(w, req.Dir, "") }, log)
	if err != nil {
		if msg := scrub(err.Error(), secrets); msg != err.Error() {
			return &scrubbedError{msg: msg, err: err}
		}
		return err
	}
	say("info", "built "+req.Tag)
	return nil
}

// run has the engine build from the context that produce writes, and reports which of the two failed: a context that
// was refused is the real cause of whatever the engine then said about its truncated input.
func (b *Builder) run(ctx context.Context, eng Engine, opts docker.BuildOptions, produce func(w io.Writer) error, log *output) error {
	pr, pw := io.Pipe()
	produced := make(chan error, 1)
	go func() {
		err := produce(pw)
		pw.CloseWithError(err) // nil closes with EOF: the context is complete
		produced <- err
	}()
	buildErr := eng.Build(ctx, opts, pr, log.add)
	pr.CloseWithError(io.ErrClosedPipe) // let the producer end if the engine stopped reading
	if err := <-produced; err != nil && !errors.Is(err, io.ErrClosedPipe) {
		return err
	}
	var be *docker.BuildError
	if errors.As(buildErr, &be) {
		return fmt.Errorf("build failed: %s", be.Message)
	}
	return buildErr
}

// dirContext is buildContext for a directory: it is read as the tar of a repository with one top-level directory, so
// that the same rules decide what may enter the context.
func dirContext(w io.Writer, dir string, o archiveOptions) error {
	pr, pw := io.Pipe()
	walked := make(chan error, 1)
	go func() {
		err := tarDir(pw, dir, "src")
		pw.CloseWithError(err)
		walked <- err
	}()
	err := contextFromTar(w, tar.NewReader(pr), o)
	pr.CloseWithError(io.ErrClosedPipe) // stops the walk when the context was refused
	if werr := <-walked; werr != nil && !errors.Is(werr, io.ErrClosedPipe) {
		return werr
	}
	return err
}

// tarDir writes the files under dir to w as a tar: directories, regular files and the symlinks that stay inside, with
// ownership cleared, every name below the directory top (none when top is empty). A link that leaves dir is an error, and
// so is any other kind of file.
func tarDir(w io.Writer, dir, top string) error {
	tw := tar.NewWriter(w)
	prefix := ""
	if top != "" {
		prefix = top + "/"
		if err := tw.WriteHeader(&tar.Header{Typeflag: tar.TypeDir, Name: prefix, Mode: 0o755}); err != nil {
			return err
		}
	}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(dir, p)
		if err != nil {
			return err
		}
		if rel == "." {
			return nil
		}
		name := filepath.ToSlash(rel)
		fi, err := d.Info()
		if err != nil {
			return err
		}
		hdr := &tar.Header{Name: prefix + name, Mode: int64(fi.Mode().Perm()), ModTime: fi.ModTime()}
		switch {
		case d.IsDir():
			hdr.Typeflag, hdr.Name = tar.TypeDir, hdr.Name+"/"
			return tw.WriteHeader(hdr)
		case fi.Mode()&fs.ModeSymlink != 0:
			target, err := os.Readlink(p)
			if err != nil {
				return err
			}
			if err := checkSymlink(name, target); err != nil {
				return err
			}
			hdr.Typeflag, hdr.Linkname = tar.TypeSymlink, target
			return tw.WriteHeader(hdr)
		case fi.Mode().IsRegular():
			hdr.Typeflag, hdr.Size = tar.TypeReg, fi.Size()
			if err := tw.WriteHeader(hdr); err != nil {
				return err
			}
			f, err := os.Open(p)
			if err != nil {
				return err
			}
			_, cerr := io.Copy(tw, io.LimitReader(f, fi.Size()))
			if err := f.Close(); cerr == nil {
				cerr = err
			}
			return cerr
		default:
			return fmt.Errorf("%q is not a regular file, directory or symlink", name)
		}
	})
	if err != nil {
		return err
	}
	return tw.Close()
}
