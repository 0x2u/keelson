package sqlitesnap

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// The files a replacement works with, beside the database: the new one before it takes the place, and the old log and
// journal, moved aside so that SQLite never applies them to the new file.
const replacePrefix = ".keelson-restore-"

// logSuffixes are the files of the old database that must not meet the new one.
var logSuffixes = []string{"-wal", "-journal"}

func replaceNames(file string) (next, aside string) {
	next = filepath.Join(filepath.Dir(file), replacePrefix+filepath.Base(file))
	return next, next + ".old"
}

// Replace puts the database file src in the place of file, atomically, after checking its integrity. file keeps its owner
// and mode (a file that does not exist gets those of its directory), and the old log, journal and index are removed with
// it. On any failure file and its log are as they were. Nothing may have file open meanwhile.
func Replace(ctx context.Context, src, file string) (Summary, error) {
	if err := RecoverReplace(file); err != nil {
		return Summary{}, err
	}
	next, aside := replaceNames(file)
	sum, err := replace(ctx, src, file, next, aside)
	if err != nil {
		if rerr := RecoverReplace(file); rerr != nil {
			return Summary{}, fmt.Errorf("%w; and the previous database could not be put back: %v", err, rerr)
		}
		return Summary{}, err
	}
	return sum, nil
}

func replace(ctx context.Context, src, file, next, aside string) (Summary, error) {
	like, mode := filepath.Dir(file), fs.FileMode(0o600)
	switch info, err := os.Lstat(file); {
	case err == nil:
		if !info.Mode().IsRegular() {
			return Summary{}, fmt.Errorf("%s is not a regular file", file)
		}
		like, mode = file, info.Mode()&(fs.ModePerm|fs.ModeSetuid|fs.ModeSetgid|fs.ModeSticky)
	case !errors.Is(err, fs.ErrNotExist):
		return Summary{}, err
	}
	owner, err := os.Stat(like)
	if err != nil {
		return Summary{}, err
	}
	if err := copyFile(src, next); err != nil {
		return Summary{}, err
	}
	// Checked where it will serve, a directory SQLite can write its index in.
	sum, err := Check(ctx, next, Options{Integrity: true})
	if err != nil {
		return Summary{}, fmt.Errorf("the backup is not a sound database: %w", err)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if err := os.Remove(next + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return Summary{}, err
		}
	}
	if st, ok := owner.Sys().(*syscall.Stat_t); ok {
		if err := os.Chown(next, int(st.Uid), int(st.Gid)); err != nil {
			return Summary{}, err
		}
	}
	if err := os.Chmod(next, mode); err != nil {
		return Summary{}, err
	}
	syscall.Sync()
	for _, suffix := range logSuffixes {
		if err := os.Rename(file+suffix, aside+suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return Summary{}, err
		}
	}
	if err := os.Rename(next, file); err != nil {
		return Summary{}, err
	}
	syscall.Sync()
	if err := os.Remove(file + "-shm"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return Summary{}, err
	}
	return sum, RecoverReplace(file)
}

// RecoverReplace settles what a replacement that was interrupted left beside file: while the new file has not taken the
// place, the old log and journal go back to the old one; after, they are removed.
func RecoverReplace(file string) error {
	next, aside := replaceNames(file)
	_, err := os.Lstat(next)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	pending := err == nil
	for _, suffix := range logSuffixes {
		var err error
		if pending {
			err = os.Rename(aside+suffix, file+suffix)
		} else {
			err = os.Remove(aside + suffix)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	for _, name := range []string{next + "-wal", next + "-shm", next} {
		if err := os.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}
