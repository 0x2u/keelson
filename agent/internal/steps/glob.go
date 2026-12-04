package steps

import (
	"errors"
	"fmt"
	"io/fs"
	"path"
	"path/filepath"
	"sort"
	"strings"
)

// GlobMatch reports whether a path, relative and with "/" separators, matches a glob: segments are matched one by one,
// `*` stands for any characters within a segment and a `**` segment for any number of directories (including none). A
// trailing `**` stands for what is inside a directory, not the directory itself.
func GlobMatch(glob, file string) bool {
	return matchSegments(strings.Split(glob, "/"), strings.Split(file, "/"))
}

func matchSegments(g, f []string) bool {
	for len(g) > 0 {
		if g[0] == "**" {
			if len(g) == 1 {
				return len(f) > 0
			}
			for i := 0; i <= len(f); i++ {
				if matchSegments(g[1:], f[i:]) {
					return true
				}
			}
			return false
		}
		if len(f) == 0 || !matchSegment(g[0], f[0]) {
			return false
		}
		g, f = g[1:], f[1:]
	}
	return len(f) == 0
}

// matchSegment matches one path segment against a pattern whose only wildcard is `*`.
func matchSegment(pat, s string) bool {
	parts := strings.Split(pat, "*")
	if len(parts) == 1 {
		return pat == s
	}
	if !strings.HasPrefix(s, parts[0]) {
		return false
	}
	s = s[len(parts[0]):]
	for _, mid := range parts[1 : len(parts)-1] {
		i := strings.Index(s, mid)
		if i < 0 {
			return false
		}
		s = s[i+len(mid):]
	}
	last := parts[len(parts)-1]
	return strings.HasSuffix(s, last) && len(s) >= len(last)
}

// couldMatchInside reports whether a file below the directory dir (relative, "/" separators) can match the glob, so that a
// directory no glob can reach (node_modules) is not walked.
func couldMatchInside(glob, dir string) bool {
	g := strings.Split(glob, "/")
	for i, seg := range strings.Split(dir, "/") {
		switch {
		case i >= len(g):
			return false
		case g[i] == "**":
			return true
		case !matchSegment(g[i], seg):
			return false
		}
	}
	return true
}

// globBase is the literal directory a glob starts with: "dist/*" is "dist", "site/**" is "site", "a/b/c.txt" is "a/b",
// "*.md" is "".
func globBase(glob string) string {
	segs := strings.Split(glob, "/")
	var lit []string
	for i, s := range segs {
		if strings.Contains(s, "*") || i == len(segs)-1 {
			break
		}
		lit = append(lit, s)
	}
	return strings.Join(lit, "/")
}

// checkGlob refuses a glob that is not a path inside the workspace.
func checkGlob(glob string) error {
	if glob == "" || strings.HasPrefix(glob, "/") || strings.ContainsRune(glob, 0) {
		return fmt.Errorf("the glob %q is not a relative path of the workspace", glob)
	}
	for _, seg := range strings.Split(glob, "/") {
		if seg == ".." {
			return fmt.Errorf("the glob %q leaves the workspace", glob)
		}
	}
	return nil
}

// A file to publish: where it is in the workspace and where it goes under the target directory.
type pubFile struct{ src, dest string }

// selectFiles walks the workspace and returns the regular files that match a glob, with their destination: the path
// relative to the glob's literal directory prefix, so `dist/*` publishes dist/a.xpi as a.xpi and `site/**` keeps its
// subdirectories. A file selected by several globs is published once; two different files with one destination are an
// error. Symlinks are never followed nor published, and neither is a .git directory at the top (a source.dir checkout
// has one; the workspace made from it does not).
func selectFiles(ws string, globs []string) ([]pubFile, error) {
	for _, g := range globs {
		if err := checkGlob(g); err != nil {
			return nil, err
		}
	}
	found := map[string]pubFile{}
	byDest := map[string]string{}
	err := filepath.WalkDir(ws, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(ws, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if rel == "." {
				return nil
			}
			if rel == ".git" {
				return filepath.SkipDir
			}
			for _, g := range globs {
				if couldMatchInside(g, rel) {
					return nil
				}
			}
			return filepath.SkipDir
		}
		if !d.Type().IsRegular() {
			return nil
		}
		for _, g := range globs {
			if !GlobMatch(g, rel) {
				continue
			}
			dest := strings.TrimPrefix(strings.TrimPrefix(rel, globBase(g)), "/")
			if !filepath.IsLocal(dest) || path.Clean(dest) != dest {
				return fmt.Errorf("%q has no place in the published files", rel)
			}
			if other, dup := byDest[dest]; dup && other != rel {
				return fmt.Errorf("%s and %s would both be published as %s", other, rel, dest)
			}
			byDest[dest] = rel
			found[rel] = pubFile{src: rel, dest: dest}
			break
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	out := make([]pubFile, 0, len(found))
	for _, f := range found {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].dest < out[j].dest })
	if len(out) == 0 {
		return nil, errors.New("no file of the workspace matches " + strings.Join(globs, ", "))
	}
	return out, nil
}
