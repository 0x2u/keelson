// Package volumesnap saves the files of a volume in a compressed tar archive, checks such an archive and puts it back.
// It is what the hidden agent commands `volume-snapshot`, `volume-measure` and `volume-restore` run, inside a throwaway
// container that mounts the volume: the agent binary is static, so it runs in any image and needs no shell or tar.
//
// The archive keeps modes, owners (uid and gid), symbolic links, hard links, modification times, empty directories and
// long names. Sockets, pipes and devices are left out, with a note. A SQLite database found in the volume is not copied
// byte by byte but as one consistent copy (package sqlitesnap), without its -wal, -shm and -journal files. A file that
// changes while it is read is cut or padded to the size the archive announced for it and counted, and one that vanishes
// is left out and counted: neither damages the archive nor fails the backup.
package volumesnap

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
)

// LeftoverPrefix starts the name of the directory a restore works in, at the root of the volume. It is never archived.
const LeftoverPrefix = ".keelson-restore-"

// maxNotes bounds the notes of a summary: it is printed as one line, and a run's output is short.
const maxNotes = 20

// sqliteMagic starts every SQLite database file.
const sqliteMagic = "SQLite format 3\x00"

// sqliteSiblings are the files SQLite keeps beside a database: the copy of a database holds what they hold.
var sqliteSiblings = []string{"-wal", "-shm", "-journal"}

// Summary is what a command of this package prints, as one line of JSON.
type Summary struct {
	// Complete is always true: it tells the summary from any other line of JSON.
	Complete bool `json:"complete"`
	// Files counts what is not a directory: regular files, symbolic links and hard links. Bytes is the content of the
	// regular files, a hard-linked one once.
	Files int   `json:"files"`
	Dirs  int   `json:"dirs"`
	Bytes int64 `json:"bytes"`
	// Databases counts the SQLite databases stored as a consistent copy.
	Databases int `json:"databases,omitempty"`
	// Changed, Vanished and Skipped count the files that changed while they were read, the ones that were gone before they
	// could be, and the sockets, pipes and devices left out.
	Changed  int      `json:"changed,omitempty"`
	Vanished int      `json:"vanished,omitempty"`
	Skipped  int      `json:"skipped,omitempty"`
	Notes    []string `json:"notes,omitempty"`
}

func (s *Summary) note(format string, args ...any) {
	if len(s.Notes) < maxNotes {
		s.Notes = append(s.Notes, fmt.Sprintf(format, args...))
	}
}

// Create writes the archive of the files under dir to dst, a file that must not exist and that only its owner can read.
// scratch is a directory for the copies of SQLite databases, emptied as they are stored; owner, when not empty, is the
// "uid:gid" dst is given: the archive is made as root and the agent that encrypts it is not. On any failure dst is removed.
func Create(ctx context.Context, dir, dst, scratch, owner string) (Summary, error) {
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return Summary{}, err
	}
	gz := gzip.NewWriter(out)
	w := &walker{dir: dir, tw: tar.NewWriter(gz), scratch: scratch}
	sum, err := w.run(ctx)
	if err == nil {
		err = w.tw.Close()
	}
	if err == nil {
		err = gz.Close()
	}
	if cerr := out.Close(); err == nil {
		err = cerr
	}
	if err == nil && owner != "" {
		var uid, gid int
		if uid, gid, err = parseOwner(owner); err == nil {
			err = os.Chown(dst, uid, gid)
		}
	}
	if err != nil {
		os.Remove(dst)
		return Summary{}, err
	}
	return sum, nil
}

// Measure counts what an archive of dir would hold, reading no content but the head of each file.
func Measure(ctx context.Context, dir string) (Summary, error) {
	return (&walker{dir: dir}).run(ctx)
}

func parseOwner(owner string) (uid, gid int, err error) {
	u, g, ok := strings.Cut(owner, ":")
	if uid, err = strconv.Atoi(u); err == nil && ok {
		gid, err = strconv.Atoi(g)
	}
	if err != nil || !ok || uid < 0 || gid < 0 {
		return 0, 0, fmt.Errorf("owner %q is not uid:gid", owner)
	}
	return uid, gid, nil
}

type inode struct{ dev, ino uint64 }

// walker goes through a volume once. With no tar writer it only counts.
type walker struct {
	dir     string
	scratch string
	root    *os.Root
	tw      *tar.Writer
	// links is the first name of each file that has several; copied the SQLite databases stored as a consistent copy.
	links  map[inode]string
	copied map[string]bool
	sum    Summary
	// beforeRead, set by tests, runs between a file's header and its content.
	beforeRead func(rel string)
}

func (w *walker) run(ctx context.Context) (Summary, error) {
	root, err := os.OpenRoot(w.dir)
	if err != nil {
		return Summary{}, err
	}
	defer root.Close()
	w.root, w.links, w.copied = root, map[inode]string{}, map[string]bool{}
	info, err := root.Stat(".")
	if err != nil {
		return Summary{}, err
	}
	// The root of the volume has an owner and a mode of its own, which an application depends on.
	if err := w.header(header(".", info, tar.TypeDir)); err != nil {
		return Summary{}, err
	}
	if err := w.children(ctx, "."); err != nil {
		return Summary{}, err
	}
	w.sum.Complete = true
	return w.sum, nil
}

// header builds the entry of rel with the mode, the owner and the time the file has.
func header(rel string, info fs.FileInfo, typ byte) *tar.Header {
	h := &tar.Header{Typeflag: typ, Name: rel, ModTime: info.ModTime(), Format: tar.FormatPAX}
	if typ == tar.TypeDir {
		h.Name += "/"
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok {
		h.Mode, h.Uid, h.Gid = int64(st.Mode)&0o7777, int(st.Uid), int(st.Gid)
	}
	return h
}

func (w *walker) header(h *tar.Header) error {
	if w.tw == nil {
		return nil
	}
	return w.tw.WriteHeader(h)
}

func (w *walker) vanished(rel string) {
	w.sum.Vanished++
	w.sum.note("%s vanished while the volume was read", rel)
}

func (w *walker) changed(rel string) {
	w.sum.Changed++
	w.sum.note("%s changed while it was read", rel)
}

// children stores what a directory holds, in the order of the names: a database comes before the files beside it.
func (w *walker) children(ctx context.Context, dir string) error {
	f, err := w.root.Open(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			w.vanished(dir)
			return nil
		}
		return err
	}
	entries, err := f.ReadDir(-1)
	f.Close()
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			w.vanished(dir)
			return nil
		}
		return err
	}
	slices.SortFunc(entries, func(a, b fs.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	if w.tw != nil && isRunningPostgres(entries) {
		return fmt.Errorf("%s holds the files of a running PostgreSQL server: a copy of them is not a backup, declare the database as a service of engine postgres instead", path.Join("/", dir))
	}
	for _, e := range entries {
		if dir == "." && strings.HasPrefix(e.Name(), LeftoverPrefix) {
			continue
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := w.entry(ctx, path.Join(dir, e.Name())); err != nil {
			return err
		}
	}
	return nil
}

// isRunningPostgres says a directory is the data directory of a PostgreSQL server that runs, or that did not stop cleanly:
// its files, read one after the other, are of no single moment and may not start again.
func isRunningPostgres(entries []fs.DirEntry) bool {
	has := func(name string) bool {
		return slices.ContainsFunc(entries, func(e fs.DirEntry) bool { return e.Name() == name })
	}
	return has("PG_VERSION") && has("postmaster.pid")
}

func (w *walker) entry(ctx context.Context, rel string) error {
	for _, suffix := range sqliteSiblings {
		if base, ok := strings.CutSuffix(rel, suffix); ok && w.copied[base] {
			return nil
		}
	}
	info, err := w.root.Lstat(rel)
	if errors.Is(err, fs.ErrNotExist) {
		w.vanished(rel)
		return nil
	}
	if err != nil {
		return err
	}
	switch mode := info.Mode(); {
	case mode.IsDir():
		if err := w.header(header(rel, info, tar.TypeDir)); err != nil {
			return err
		}
		w.sum.Dirs++
		return w.children(ctx, rel)
	case mode&fs.ModeSymlink != 0:
		target, err := w.root.Readlink(rel)
		if err != nil {
			w.vanished(rel)
			return nil
		}
		h := header(rel, info, tar.TypeSymlink)
		h.Linkname = target
		w.sum.Files++
		return w.header(h)
	case mode.IsRegular():
		return w.file(ctx, rel, info)
	default:
		w.sum.Skipped++
		w.sum.note("%s is a socket, a pipe or a device: left out", rel)
		return nil
	}
}

// file stores one regular file, or a link to the name it was already stored under.
func (w *walker) file(ctx context.Context, rel string, seen fs.FileInfo) error {
	// O_NONBLOCK: a file replaced by a pipe since it was listed must not block the backup.
	f, err := w.root.OpenFile(rel, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ELOOP) || errors.Is(err, syscall.ENXIO) {
			w.vanished(rel)
			return nil
		}
		return err
	}
	defer f.Close()
	// What was opened is what is described: an application that replaces a file by a rename gives a newer one than listed.
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		w.changed(rel)
		return nil
	}
	var id inode
	linked := false
	if st, ok := info.Sys().(*syscall.Stat_t); ok && st.Nlink > 1 {
		id, linked = inode{uint64(st.Dev), uint64(st.Ino)}, true
		if first, ok := w.links[id]; ok {
			h := header(rel, info, tar.TypeLink)
			h.Linkname = first
			w.sum.Files++
			return w.header(h)
		}
	}

	content, size := io.ReaderAt(f), info.Size()
	if isSQLite(f, size) {
		if w.tw == nil {
			w.copied[rel] = true
		} else {
			copied, n, done, err := w.database(ctx, rel)
			if err != nil {
				return err
			}
			if done != nil {
				defer done()
				content, size = copied, n
				w.copied[rel] = true
				w.sum.Databases++
			}
		}
	}

	h := header(rel, info, tar.TypeReg)
	h.Size = size
	if err := w.header(h); err != nil {
		return err
	}
	if linked {
		w.links[id] = rel
	}
	w.sum.Files++
	w.sum.Bytes += size
	if w.tw == nil {
		return nil
	}
	if w.beforeRead != nil {
		w.beforeRead(rel)
	}
	n, err := io.CopyN(w.tw, io.NewSectionReader(content, 0, size), size)
	if err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("read %s: %w", rel, err)
	}
	if n < size { // it shrank: the entry is as long as its header says, whatever the file does
		if _, err := io.CopyN(w.tw, zeros{}, size-n); err != nil {
			return err
		}
	}
	if content == io.ReaderAt(f) {
		after, err := f.Stat()
		if err != nil {
			return err
		}
		if n < size || after.Size() != size || !after.ModTime().Equal(info.ModTime()) {
			w.changed(rel)
		}
	}
	return nil
}

func isSQLite(f *os.File, size int64) bool {
	if size < 100 { // the size of the header alone
		return false
	}
	var head [len(sqliteMagic)]byte
	_, err := f.ReadAt(head[:], 0)
	return err == nil && string(head[:]) == sqliteMagic
}

// database makes the consistent copy of the SQLite database rel and opens it; done removes it. A file SQLite cannot copy
// (damaged, or one that needs functions only its application has) returns no done: it is stored as the files are, with a
// note, rather than leaving the whole volume without a backup. A database locked by its application fails the backup, which
// is tried again: a copy of its bytes then would be half a transaction.
func (w *walker) database(ctx context.Context, rel string) (copied *os.File, size int64, done func(), err error) {
	dst := filepath.Join(w.scratch, "copy")
	// The copy goes with the files SQLite may have made beside it: the next copy takes the same name.
	remove := func() {
		for _, suffix := range append([]string{""}, sqliteSiblings...) {
			if err := os.Remove(dst + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
				w.sum.note("could not remove the copy of %s: %v", rel, err)
			}
		}
	}
	if err := sqlitesnap.Copy(ctx, filepath.Join(w.dir, rel), dst, w.scratch); err != nil {
		remove()
		if ctx.Err() != nil {
			return nil, 0, nil, ctx.Err()
		}
		if sqlitesnap.IsBusy(err) {
			return nil, 0, nil, fmt.Errorf("copy the database %s: its application holds a lock on it: %w", rel, err)
		}
		w.sum.note("%s: SQLite could not copy it (%v): stored as it is, with the files beside it", rel, err)
		return nil, 0, nil, nil
	}
	copied, err = os.Open(dst)
	if err != nil {
		return nil, 0, nil, err
	}
	info, err := copied.Stat()
	if err != nil {
		copied.Close()
		return nil, 0, nil, err
	}
	return copied, info.Size(), func() { copied.Close(); remove() }, nil
}

// zeros pads an entry of a file that became shorter while it was read.
type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}
