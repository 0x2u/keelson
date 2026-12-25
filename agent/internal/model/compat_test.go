package model

import (
	"os"
	"path/filepath"
	"testing"
)

// The promise of docs/stability.md: a file a released version accepts is accepted by every later one of the same major
// version. testdata/compat holds the configuration directories of past releases, one folder each, as they were: a folder is
// added at a release and never edited afterwards. When this fails, it is the change that is wrong, not the file.
func TestConfigurationsOfPastReleasesStillLoad(t *testing.T) {
	releases, err := filepath.Glob("testdata/compat/*")
	if err != nil || len(releases) == 0 {
		t.Fatalf("no frozen configuration (%v)", err)
	}
	for _, release := range releases {
		t.Run(filepath.Base(release), func(t *testing.T) {
			dir := t.TempDir()
			if err := os.CopyFS(dir, os.DirFS(release)); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(filepath.Join(dir, "projects"), filepath.Join(dir, ProjectsDirName)); err != nil {
				t.Fatal(err)
			}
			cfg, is := LoadDir(dir)
			if errs := errorsOf(is); len(errs) > 0 {
				t.Fatalf("refused now: %v", errs)
			}
			if len(cfg.Projects) < 10 {
				t.Fatalf("only %d projects were read", len(cfg.Projects))
			}
			if errs := errorsOf(cfg.Check()); len(errs) > 0 {
				t.Fatalf("refused now: %v", errs)
			}
		})
	}
}
