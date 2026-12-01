package steps

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"syscall"
)

// The versions of a `static` or `files` service live side by side in a directory, one subdirectory each, and a symlink
// named currentLink points at the one that serves. Switching the link is the whole activation and the whole rollback.
const (
	currentLink = "current"
	stagingMark = ".staging-"
	linkMark    = ".link-"
)

// ErrNoPrevious is returned by Previous when no version is older than the current one.
var ErrNoPrevious = errors.New("there is no earlier version")

// PublishFiles copies the regular files of the workspace that the globs select into dest, one at a time and atomically: a
// reader gets the old file or the new one, never half of it. A file goes to the path it has relative to the literal
// directory its glob starts with (`dist/*` publishes dist/a.xpi as a.xpi, `site/**` keeps its subdirectories). It returns
// how many files were published; no match is an error. A glob that leaves the workspace is refused, and symlinks are
// never followed.
func PublishFiles(workspace string, globs []string, dest string) (int, error) {
	files, err := selectFiles(workspace, globs)
	if err != nil {
		return 0, err
	}
	for _, f := range files {
		if err := publishFile(filepath.Join(workspace, filepath.FromSlash(f.src)), filepath.Join(dest, filepath.FromSlash(f.dest))); err != nil {
			return 0, fmt.Errorf("publish %s: %w", f.dest, err)
		}
	}
	return len(files), nil
}

// publishFile writes src to dst through a temporary file in the same directory and a rename. dst's directories are
// created; a file is world-readable (a proxy serves it).
func publishFile(src, dst string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	// O_NOFOLLOW: a step that ran in the workspace cannot make a file a link to something outside it.
	in, err := os.OpenFile(src, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".keelson-*.tmp")
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			tmp.Close()
			os.Remove(tmp.Name())
		}
	}()
	if _, err := io.Copy(tmp, in); err != nil {
		return err
	}
	if err := tmp.Chmod(0o644); err != nil {
		return err
	}
	if err := tmp.Sync(); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), dst); err != nil {
		return err
	}
	committed = true
	return nil
}

// plainName reports whether s can be the name of one directory under a directory of ours: no separator, nothing hidden.
func plainName(s string) bool {
	return s != "" && !strings.HasPrefix(s, ".") && !strings.ContainsAny(s, "/\\\x00")
}

// checkVersion refuses a version id that is not a plain directory name of versionsDir.
func checkVersion(version string) error {
	if !plainName(version) || version == currentLink {
		return fmt.Errorf("%q is not a version id", version)
	}
	return nil
}

// PublishVersion publishes the files the globs select, as PublishFiles does, into <versionsDir>/<version>. The version
// appears whole or not at all: it is written under a staging name and renamed. It refuses a version that exists. Nothing
// serves it until Activate.
func PublishVersion(workspace string, globs []string, versionsDir, version string) error {
	if err := checkVersion(version); err != nil {
		return err
	}
	if err := os.MkdirAll(versionsDir, 0o755); err != nil {
		return err
	}
	final := filepath.Join(versionsDir, version)
	if _, err := os.Lstat(final); err == nil {
		return fmt.Errorf("version %s is already published", version)
	}
	stage, err := os.MkdirTemp(versionsDir, stagingMark+"*")
	if err != nil {
		return err
	}
	if err := os.Chmod(stage, 0o755); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if _, err := PublishFiles(workspace, globs, stage); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if err := os.Rename(stage, final); err != nil {
		os.RemoveAll(stage)
		return err
	}
	return nil
}

// Activate makes the version serve: it switches the `current` link to it by creating a link under another name and
// renaming it over the old one, so that a reader finds the old version or the new one and the link never dangles. The link
// is relative, so that the directory can be moved.
func Activate(versionsDir, version string) error {
	if err := checkVersion(version); err != nil {
		return err
	}
	if fi, err := os.Lstat(filepath.Join(versionsDir, version)); err != nil || !fi.IsDir() {
		return fmt.Errorf("version %s is not published", version)
	}
	tmp, err := os.MkdirTemp(versionsDir, linkMark+"*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	// The link is made inside a private directory (a unique name that cannot exist), then moved to its place.
	staged := filepath.Join(tmp, currentLink)
	if err := os.Symlink(version, staged); err != nil {
		return err
	}
	return os.Rename(staged, filepath.Join(versionsDir, currentLink))
}

// Current is the version `current` points at; an empty string when nothing is active yet.
func Current(versionsDir string) (string, error) {
	target, err := os.Readlink(filepath.Join(versionsDir, currentLink))
	switch {
	case errors.Is(err, os.ErrNotExist):
		return "", nil
	case err != nil:
		return "", err
	}
	if err := checkVersion(target); err != nil {
		return "", fmt.Errorf("the current link points at %q", target)
	}
	return target, nil
}

// Versions lists the published versions, oldest first. Version ids sort in the order they were published (a timestamp
// first), which is what Previous and Prune rely on.
func Versions(versionsDir string) ([]string, error) {
	entries, err := os.ReadDir(versionsDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if e.IsDir() && checkVersion(e.Name()) == nil {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out, nil
}

// Previous is the version a rollback goes to: the newest one older than the current. It fails with ErrNoPrevious when
// there is none, and when nothing is active.
func Previous(versionsDir string) (string, error) {
	cur, err := Current(versionsDir)
	if err != nil {
		return "", err
	}
	if cur == "" {
		return "", ErrNoPrevious
	}
	all, err := Versions(versionsDir)
	if err != nil {
		return "", err
	}
	for i := len(all) - 1; i >= 0; i-- {
		if all[i] < cur {
			return all[i], nil
		}
	}
	return "", ErrNoPrevious
}

// Prune removes the versions beyond the keep newest ones, and the staging leftovers of a crashed publication (the caller
// does not publish into the directory at the same time). The current version and the ones in protect are never removed,
// whatever their age and the count.
func Prune(versionsDir string, keep int, protect ...string) error {
	cur, err := Current(versionsDir)
	if err != nil {
		return err
	}
	all, err := Versions(versionsDir)
	if err != nil {
		return err
	}
	var errs []error
	for i, v := range all {
		if i >= len(all)-max(keep, 0) || v == cur || slices.Contains(protect, v) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(versionsDir, v)); err != nil {
			errs = append(errs, err)
		}
	}
	entries, err := os.ReadDir(versionsDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), stagingMark) || strings.HasPrefix(e.Name(), linkMark) {
			if err := os.RemoveAll(filepath.Join(versionsDir, e.Name())); err != nil {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}
