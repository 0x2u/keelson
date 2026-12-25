package volumesnap

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// A restore works in a directory of the volume itself, "<LeftoverPrefix><random>", so that its files move into place by
// renames on one filesystem:
//
//	new/        the archive, extracted before anything of the volume moves
//	old/        the files of the volume, moved aside
//	installing  exists once every old file is in old/: what is at the root of the volume then comes from new/
//	done        exists once every new file is in place
//
// The two markers say how far a swap that was interrupted got, so that Recover puts the volume back as one whole: the old
// files until done exists, the new ones after.
const (
	newDir     = "new"
	oldDir     = "old"
	installing = "installing"
	done       = "done"
)

// Check reads the archive to its end and describes it. It refuses what Restore would refuse.
func Check(ctx context.Context, archive string) (Summary, error) {
	return read(ctx, archive, func(_ *tar.Header, _ string, body io.Reader) error {
		_, err := io.Copy(io.Discard, body)
		return err
	})
}

// validName says an entry's name stays in the root: relative, clean, without "..", and not in a restore's own directory.
func validName(name string) bool {
	return name != "" && name != "." && !path.IsAbs(name) && path.Clean(name) == name && name != ".." &&
		!strings.HasPrefix(name, "../") && !strings.ContainsRune(name, 0) && !strings.HasPrefix(name, LeftoverPrefix)
}

// read walks the entries of an archive, refusing every one that could write outside the root it is extracted into: a name
// that is absolute or climbs with "..", an entry below something that is not a directory of the archive (a symbolic link,
// above all: nothing is ever written through one), a hard link to a name outside, and any type but directory, file and
// link. A symbolic link's target is only data, kept as it was: it is resolved by the application in its own container.
// visit gets each entry with its clean name, "" for the root.
func read(ctx context.Context, archive string, visit func(h *tar.Header, name string, body io.Reader) error) (Summary, error) {
	f, err := os.Open(archive)
	if err != nil {
		return Summary{}, err
	}
	defer f.Close()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return Summary{}, fmt.Errorf("the archive is not a compressed tar: %w", err)
	}
	tr := tar.NewReader(gz)
	var sum Summary
	dirs := map[string]bool{".": true}
	entries := 0
	for {
		if err := ctx.Err(); err != nil {
			return Summary{}, err
		}
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return Summary{}, fmt.Errorf("read the archive: %w", err)
		}
		entries++
		name := h.Name
		if h.Typeflag == tar.TypeDir {
			name = strings.TrimSuffix(name, "/")
			if name == "." {
				if err := visit(h, "", tr); err != nil {
					return Summary{}, err
				}
				continue
			}
		}
		if !validName(name) {
			return Summary{}, fmt.Errorf("the archive is refused: %q is not a name inside the volume", h.Name)
		}
		if !dirs[path.Dir(name)] {
			return Summary{}, fmt.Errorf("the archive is refused: %q is below something that is not a directory of the archive", h.Name)
		}
		if dirs[name] {
			return Summary{}, fmt.Errorf("the archive is refused: %q is there twice", h.Name)
		}
		switch h.Typeflag {
		case tar.TypeDir:
			dirs[name] = true
			sum.Dirs++
		case tar.TypeReg:
			sum.Files++
			sum.Bytes += h.Size
		case tar.TypeSymlink:
			if h.Linkname == "" {
				return Summary{}, fmt.Errorf("the archive is refused: the link %q has no target", h.Name)
			}
			sum.Files++
		case tar.TypeLink:
			if !validName(h.Linkname) || !dirs[path.Dir(h.Linkname)] || dirs[h.Linkname] {
				return Summary{}, fmt.Errorf("the archive is refused: the hard link %q points at %q, outside the volume", h.Name, h.Linkname)
			}
			sum.Files++
		default:
			return Summary{}, fmt.Errorf("the archive is refused: %q is neither a file, a directory nor a link", h.Name)
		}
		if err := visit(h, name, tr); err != nil {
			return Summary{}, fmt.Errorf("%s: %w", name, err)
		}
	}
	if entries == 0 {
		return Summary{}, errors.New("the archive is empty")
	}
	// The end of the compressed stream, where its checksum is.
	if _, err := io.Copy(io.Discard, gz); err != nil {
		return Summary{}, fmt.Errorf("read the archive: %w", err)
	}
	sum.Complete = true
	return sum, nil
}

// Restore replaces the content of dir with that of the archive. The archive is extracted beside the files before any of
// them moves; they are then swapped by renames and the old ones removed. On any failure dir holds what it held before.
// Nothing else may write to dir meanwhile.
func Restore(ctx context.Context, archive, dir string) (Summary, error) {
	if err := Recover(dir); err != nil {
		return Summary{}, err
	}
	work := filepath.Join(dir, LeftoverPrefix+strings.ToLower(rand.Text()[:8]))
	for _, d := range []string{work, filepath.Join(work, newDir), filepath.Join(work, oldDir)} {
		if err := os.Mkdir(d, 0o700); err != nil {
			return Summary{}, errors.Join(err, os.RemoveAll(work))
		}
	}
	sum, rootHeader, err := extract(ctx, archive, filepath.Join(work, newDir))
	if err == nil {
		err = swap(ctx, dir, work, rootHeader)
	}
	if err != nil {
		if rerr := Recover(dir); rerr != nil {
			return Summary{}, fmt.Errorf("%w; and the previous files could not be put back: %v", err, rerr)
		}
		return Summary{}, err
	}
	if err := cleanup(work); err != nil {
		sum.note("the previous files could not be removed from %s: %v", filepath.Base(work), err)
	}
	return sum, nil
}

// keepFree is the room a restore leaves on the disk of the volume, which other services write to as well.
const keepFree = 256 << 20

// freeBytes is the space left on the filesystem of dir; a variable so that a test can say how much there is.
var freeBytes = func(dir string) (uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(dir, &st); err != nil {
		return 0, err
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}

// extract writes the archive into the empty directory dir and returns the entry of the root of the volume.
func extract(ctx context.Context, archive, dir string) (Summary, *tar.Header, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Summary{}, nil, err
	}
	defer root.Close()
	var rootHeader *tar.Header
	// Directories get their mode and time once nothing more is written in them.
	var dirs []*tar.Header
	sum, err := read(ctx, archive, func(h *tar.Header, name string, body io.Reader) error {
		switch h.Typeflag {
		case tar.TypeDir:
			if name == "" {
				rootHeader = h
				return nil
			}
			d := *h
			d.Name = name
			dirs = append(dirs, &d)
			return root.Mkdir(name, 0o700)
		case tar.TypeReg:
			free, err := freeBytes(dir)
			if err != nil {
				return err
			}
			if free < uint64(h.Size)+keepFree {
				return errors.New("not enough free space on the disk of the volume, which must hold the current and the restored files at once: free some first")
			}
			f, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
			if err != nil {
				return err
			}
			_, err = io.Copy(f, body)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return err
			}
			return metadata(root, name, h)
		case tar.TypeSymlink:
			if err := root.Symlink(h.Linkname, name); err != nil {
				return err
			}
			if err := root.Lchown(name, h.Uid, h.Gid); err != nil {
				return err
			}
			return linkTime(root, name, h.ModTime)
		default: // a hard link: read admits no other type
			info, err := root.Lstat(h.Linkname)
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() {
				return fmt.Errorf("the archive is refused: %q is not a file a hard link can name", h.Linkname)
			}
			return root.Link(h.Linkname, name)
		}
	})
	if err != nil {
		return Summary{}, nil, err
	}
	for _, h := range slices.Backward(dirs) {
		if err := metadata(root, h.Name, h); err != nil {
			return Summary{}, nil, fmt.Errorf("%s: %w", h.Name, err)
		}
	}
	return sum, rootHeader, nil
}

// fileMode is the mode of a header as the os package writes it.
func fileMode(mode int64) fs.FileMode {
	m := fs.FileMode(mode & 0o777)
	if mode&0o4000 != 0 {
		m |= fs.ModeSetuid
	}
	if mode&0o2000 != 0 {
		m |= fs.ModeSetgid
	}
	if mode&0o1000 != 0 {
		m |= fs.ModeSticky
	}
	return m
}

// metadata gives a file or a directory the owner, the mode and the time of its entry. The owner first: changing it clears
// the set-id bits.
func metadata(root *os.Root, name string, h *tar.Header) error {
	if err := root.Lchown(name, h.Uid, h.Gid); err != nil {
		return err
	}
	if err := root.Chmod(name, fileMode(h.Mode)); err != nil {
		return err
	}
	return root.Chtimes(name, h.ModTime, h.ModTime)
}

// linkTime sets the time of a symbolic link itself, which os has no call for.
func linkTime(root *os.Root, name string, t time.Time) error {
	parent, err := root.Open(path.Dir(name))
	if err != nil {
		return err
	}
	defer parent.Close()
	ts, err := unix.TimeToTimespec(t)
	if err != nil {
		return err
	}
	return unix.UtimesNanoAt(int(parent.Fd()), path.Base(name), []unix.Timespec{ts, ts}, unix.AT_SYMLINK_NOFOLLOW)
}

// swap moves the files of dir aside and the extracted ones into their place.
func swap(ctx context.Context, dir, work string, rootHeader *tar.Header) error {
	if err := ctx.Err(); err != nil { // the last moment to give up with nothing moved
		return err
	}
	syscall.Sync() // the extracted files are on disk before the old ones give up their place
	if err := move(dir, filepath.Join(work, oldDir)); err != nil {
		return fmt.Errorf("move the current files aside: %w", err)
	}
	if err := mark(work, installing); err != nil {
		return err
	}
	if err := move(filepath.Join(work, newDir), dir); err != nil {
		return fmt.Errorf("put the restored files in place: %w", err)
	}
	if rootHeader != nil {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return err
		}
		defer root.Close()
		if err := metadata(root, ".", rootHeader); err != nil {
			return fmt.Errorf("set the owner and mode of the volume: %w", err)
		}
	}
	return mark(work, done)
}

// rename is os.Rename; a variable so that a test can make a swap fail half way.
var rename = os.Rename

// move renames every entry of from into to, a restore's own directory left where it is.
func move(from, to string) error {
	entries, err := os.ReadDir(from)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), LeftoverPrefix) {
			continue
		}
		if err := rename(filepath.Join(from, e.Name()), filepath.Join(to, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

func mark(work, name string) error {
	if err := os.WriteFile(filepath.Join(work, name), nil, 0o600); err != nil {
		return err
	}
	syscall.Sync()
	return nil
}

// Recover settles what a restore that was interrupted left in dir: until its swap was complete the previous files are put
// back, after it the restored ones stay. Running it again, or after an interrupted run of it, gives the same result.
func Recover(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), LeftoverPrefix) {
			continue
		}
		work := filepath.Join(dir, e.Name())
		if !exists(filepath.Join(work, done)) {
			if err := rollBack(dir, work); err != nil {
				return err
			}
		}
		if err := cleanup(work); err != nil {
			return err
		}
	}
	return nil
}

func rollBack(dir, work string) error {
	if exists(filepath.Join(work, installing)) {
		// Everything at the root came from the archive: it goes back, and only then is the mark removed.
		if err := move(dir, filepath.Join(work, newDir)); err != nil {
			return err
		}
		syscall.Sync()
		if err := os.Remove(filepath.Join(work, installing)); err != nil {
			return err
		}
		syscall.Sync()
	}
	old := filepath.Join(work, oldDir)
	if !exists(old) {
		return nil
	}
	if err := move(old, dir); err != nil {
		return err
	}
	syscall.Sync()
	return nil
}

// cleanup removes a restore's directory, the mark that the swap is done last: a cleanup cut short is never taken for a swap
// that has to be undone.
func cleanup(work string) error {
	for _, name := range []string{oldDir, newDir, installing, done} {
		if err := os.RemoveAll(filepath.Join(work, name)); err != nil {
			return err
		}
	}
	return os.Remove(work)
}

func exists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}
