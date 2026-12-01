package deploy

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
)

// registerKinds adds the activators of the kinds that have no container: static and files (a directory of versions and
// a link), job and database (a definition that is recorded).
func (e *Engine) registerKinds() {
	e.Register(newSiteActivator(e, "static"))
	e.Register(newSiteActivator(e, "files"))
	e.Register(newJobActivator(e))
	e.Register(newDatabaseActivator(e))
}

// versionStamp is the layout of the timestamp that starts a version id: it sorts in publication order, which is what
// Previous and Prune of the steps package rely on.
const versionStamp = "20060102T150405Z"

// localSuffix ends the id of a version built from the project's source directory, which has no commit.
const localSuffix = "local"

// versionIDPattern is a version id: a UTC timestamp, a dash and seven hexadecimal digits (or "local").
var versionIDPattern = regexp.MustCompile(`^\d{8}T\d{6}Z-([0-9a-f]{7}|` + localSuffix + `)$`)

// newVersionID names the version made at now from commit sha ("" for the source directory).
func newVersionID(now time.Time, sha string) string {
	suffix := localSuffix
	if sha != "" {
		suffix = sha[:7]
	}
	return now.UTC().Format(versionStamp) + "-" + suffix
}

// resolveID turns a request into a version id for the kinds that name versions that way: the version asked for, a new id
// for a commit, a new id for the source directory of the project. build says a workspace is needed to make it.
func resolveID(e *Engine, in Instance, req Request) (version string, buildIt bool, err error) {
	asked := 0
	for _, s := range []string{req.Version, req.Tag, req.Digest, req.SHA} {
		if s != "" {
			asked++
		}
	}
	switch {
	case asked > 1:
		return "", false, fmt.Errorf("%w: give one of version or sha", ErrInvalidTarget)
	case req.Tag != "" || req.Digest != "":
		return "", false, fmt.Errorf("%w: a %s service has no tag or digest: give a version or a commit", ErrInvalidTarget, in.Service.Kind)
	case req.Version != "":
		if !versionIDPattern.MatchString(req.Version) {
			return "", false, fmt.Errorf("%w: %q is not a version id (<UTC timestamp>-<sha7>)", ErrInvalidTarget, req.Version)
		}
		return req.Version, false, nil
	}
	if e.o.Workspaces == nil || e.o.Steps == nil {
		return "", false, ErrNoBuild
	}
	switch {
	case req.SHA != "":
		if !build.ValidSHA(req.SHA) {
			return "", false, fmt.Errorf("%w: %q is not a full commit hash", ErrInvalidTarget, req.SHA)
		}
		return newVersionID(e.now(), req.SHA), true, nil
	case in.Project.Source != nil && in.Project.Source.Dir != "":
		return newVersionID(e.now(), ""), true, nil
	}
	return "", false, fmt.Errorf("%w: name a commit to build or a version: the project has no source.dir", ErrInvalidTarget)
}

// sitesDir is the directory of the versions of a service: <data>/sites/<Base>, with the link `current` beside the version
// directories. It is the directory desired.go serves (see SiteRoot).
func sitesDir(dataDir string, ref model.Ref) string {
	return filepath.Dir(SiteRoot(dataDir, ref))
}

// copyVersion copies the version directory src to dst, which must not exist: it appears whole or not at all (copied under
// a staging name and renamed). Files keep their permissions; links stay links.
func copyVersion(src, dst string) error {
	parent := filepath.Dir(dst)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(parent, ".stage-*")
	if err != nil {
		return err
	}
	if err := copyTree(src, stage); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if err := os.Chmod(stage, 0o755); err != nil {
		os.RemoveAll(stage)
		return err
	}
	if err := os.Rename(stage, dst); err != nil {
		os.RemoveAll(stage)
		return err
	}
	return nil
}

func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		out := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			if rel == "." {
				return nil
			}
			return os.Mkdir(out, 0o755)
		case d.Type()&fs.ModeSymlink != 0:
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(target, out)
		case d.Type().IsRegular():
			info, err := d.Info()
			if err != nil {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			return os.WriteFile(out, data, info.Mode().Perm())
		}
		return nil // sockets and devices are not part of a site
	})
}

// isDir reports whether path is a directory (and not a link to one).
func isDir(path string) bool {
	fi, err := os.Lstat(path)
	return err == nil && fi.IsDir()
}

// cleanRel refuses a path that leaves its root, for the index of a site.
func cleanRel(p string) (string, error) {
	c := filepath.Clean(filepath.FromSlash(strings.TrimPrefix(p, "/")))
	if c == ".." || strings.HasPrefix(c, ".."+string(filepath.Separator)) || filepath.IsAbs(c) {
		return "", errors.New("the path leaves the site")
	}
	return c, nil
}
