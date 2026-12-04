package steps

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// Stamp sums what the globs select in dir, as PublishFiles would publish it: each file's destination, size, modification
// time and mode. It reads no content, so it is cheap enough to compute every few seconds; an equal stamp means nothing it
// selects was added, removed, rewritten or touched.
func Stamp(dir string, globs []string) (string, error) {
	files, err := selectFiles(dir, globs)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	for _, f := range files {
		fi, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(f.src)))
		if err != nil {
			return "", err
		}
		fmt.Fprintf(h, "%s\x00%d\x00%d\x00%o\x00", f.dest, fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// SamePublished reports whether the version directory published holds exactly the files the globs select in dir: the
// same paths, and the same bytes in each.
func SamePublished(dir string, globs []string, published string) (bool, error) {
	files, err := selectFiles(dir, globs)
	if err != nil {
		return false, err
	}
	count := 0
	err = filepath.WalkDir(published, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() {
			count++
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	if count != len(files) {
		return false, nil
	}
	for _, f := range files {
		same, err := sameFile(filepath.Join(dir, filepath.FromSlash(f.src)), filepath.Join(published, filepath.FromSlash(f.dest)))
		if err != nil || !same {
			return false, err
		}
	}
	return true, nil
}

// sameFile reports whether b is a regular file with the bytes of a. A b that does not exist is a difference, not an error.
func sameFile(a, b string) (bool, error) {
	fb, err := os.Lstat(b)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return false, nil
	case err != nil:
		return false, err
	case !fb.Mode().IsRegular():
		return false, nil
	}
	fa, err := os.Stat(a)
	if err != nil {
		return false, err
	}
	if fa.Size() != fb.Size() {
		return false, nil
	}
	ra, err := os.Open(a)
	if err != nil {
		return false, err
	}
	defer ra.Close()
	rb, err := os.Open(b)
	if err != nil {
		return false, err
	}
	defer rb.Close()
	bufA, bufB := make([]byte, 64<<10), make([]byte, 64<<10)
	for {
		na, errA := io.ReadFull(ra, bufA)
		nb, errB := io.ReadFull(rb, bufB)
		if na != nb || !bytes.Equal(bufA[:na], bufB[:nb]) {
			return false, nil
		}
		endA := errors.Is(errA, io.EOF) || errors.Is(errA, io.ErrUnexpectedEOF)
		endB := errors.Is(errB, io.EOF) || errors.Is(errB, io.ErrUnexpectedEOF)
		switch {
		case errA != nil && !endA:
			return false, errA
		case errB != nil && !endB:
			return false, errB
		case endA || endB:
			return endA && endB, nil
		}
	}
}
