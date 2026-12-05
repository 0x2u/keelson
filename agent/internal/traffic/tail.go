package traffic

import (
	"bufio"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/0x2u/keelson/agent/internal/store"
)

// maxLine is the longest line read; a longer one (a request with huge headers) is skipped whole.
const maxLine = 256 << 10

// Tailer follows one file the way `tail -F` does, line by line, and knows where it stands as a cursor: the file's inode
// and the offset after the last complete line it handed out. A line still being written is read once it is complete.
//
// Caddy rotates its log by renaming the file and creating a new one. The tailer keeps the renamed file open until it has
// read it to the end, then goes on with the new one from its start. Resumed from a cursor whose file was rotated meanwhile,
// it finds the renamed file by its inode in the same directory (as long as it is not compressed yet) and reads what is
// left of it first. A file truncated in place is read again from its start.
type Tailer struct {
	path string
	// resume is the cursor to start from, until the first file is opened.
	resume *store.TrafficCursor

	f    *os.File
	ino  uint64
	off  int64
	r    *bufio.Reader
	skip bool // inside a line longer than maxLine
}

// NewTailer returns a tailer of path that starts where from stands when it is about the same path, at the start of the
// file otherwise.
func NewTailer(path string, from store.TrafficCursor) *Tailer {
	t := &Tailer{path: path, r: bufio.NewReaderSize(nil, maxLine)}
	if from.Path == path {
		t.resume = &from
	}
	return t
}

// Cursor is where the tailer stands: what was handed out is before it.
func (t *Tailer) Cursor() store.TrafficCursor {
	return store.TrafficCursor{Path: t.path, Inode: t.ino, Offset: t.off}
}

// Open reports whether the tailer holds the file.
func (t *Tailer) Open() bool { return t.f != nil }

// Close lets the file go.
func (t *Tailer) Close() {
	if t.f != nil {
		t.f.Close()
		t.f = nil
	}
}

// Poll hands every complete line written since the last call to fn, in order, following a rotation. The line is only valid
// during the call. A file that does not exist yet is not an error: nothing was written.
func (t *Tailer) Poll(fn func(line []byte)) error {
	if t.f == nil {
		if err := t.open(fn); err != nil || t.f == nil {
			return err
		}
	}
	if err := t.drain(fn); err != nil {
		return err
	}
	fi, err := os.Stat(t.path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil // renamed and not created again yet: the open file may still get its last lines
	case err != nil:
		return err
	case inode(fi) != t.ino:
		// Rotated: what the writer put in the old file before it let it go is read, then the new one from its start.
		if err := t.drain(fn); err != nil {
			return err
		}
		t.Close()
		t.ino, t.off = 0, 0
		if err := t.open(fn); err != nil || t.f == nil {
			return err
		}
		return t.drain(fn)
	case fi.Size() < t.off:
		t.off, t.skip = 0, false // truncated in place
		return t.drain(fn)
	}
	return nil
}

// open opens the file at the path: where the cursor to resume from stands when it is that file; else, after what is left of
// the cursor's file if it was rotated and can still be found, at the start.
func (t *Tailer) open(fn func([]byte)) error {
	f, err := os.Open(t.path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return err
	}
	t.f, t.ino, t.off, t.skip = f, inode(fi), 0, false
	if r := t.resume; r != nil {
		t.resume = nil
		switch {
		case r.Inode == t.ino && r.Offset <= fi.Size():
			t.off = r.Offset
		case r.Inode != t.ino:
			if err := t.finishRotated(*r, fn); err != nil {
				return err
			}
		}
	}
	return nil
}

// finishRotated reads what is left after the cursor in the file it was about, found by its inode next to the path.
func (t *Tailer) finishRotated(r store.TrafficCursor, fn func([]byte)) error {
	dir := filepath.Dir(t.path)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil // nothing to resume from; the current file is read whole
	}
	for _, e := range entries {
		if !e.Type().IsRegular() || strings.HasSuffix(e.Name(), ".gz") || strings.HasSuffix(e.Name(), ".zst") {
			continue
		}
		fi, err := e.Info()
		if err != nil || inode(fi) != r.Inode || fi.Size() < r.Offset {
			continue
		}
		old, err := os.Open(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil
		}
		defer old.Close()
		_, err = t.readFrom(old, r.Offset, fn)
		t.skip = false
		return err
	}
	return nil
}

// drain reads the open file from the offset to its end.
func (t *Tailer) drain(fn func([]byte)) error {
	off, err := t.readFrom(t.f, t.off, fn)
	t.off = off
	return err
}

// readFrom hands fn the complete lines of f from off on and returns the offset after the last one.
func (t *Tailer) readFrom(f *os.File, off int64, fn func([]byte)) (int64, error) {
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		return off, err
	}
	t.r.Reset(f)
	for {
		line, err := t.r.ReadSlice('\n')
		switch {
		case err == nil:
			off += int64(len(line))
			if !t.skip {
				fn(line[:len(line)-1])
			}
			t.skip = false
		case errors.Is(err, bufio.ErrBufferFull):
			off += int64(len(line))
			t.skip = true
		case errors.Is(err, io.EOF):
			return off, nil // a line without its end yet is read again, whole, next time
		default:
			return off, err
		}
	}
}

func inode(fi fs.FileInfo) uint64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return uint64(st.Ino)
	}
	return 0
}
