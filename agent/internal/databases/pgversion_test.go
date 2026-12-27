package databases

import (
	"errors"
	"slices"
	"testing"

	"github.com/0x2u/keelson/agent/internal/store"
)

// tocOf is the list of a dump of a server, by a pg_dump.
func tocOf(server, tool string) []string {
	return []string{";", "; Archive created at 2026-12-27 11:46:06 UTC", ";     dbname: shop",
		";     Dumped from database version: " + server, ";     Dumped by pg_dump version: " + tool, ";", "215; 1259 16385 TABLE public users shop"}
}

func TestTheListOfADumpSaysWhichPgDumpWroteIt(t *testing.T) {
	for _, c := range []struct {
		server, tool string
		behind       bool
	}{
		{"16.16 (Debian 16.16-1.pgdg13+1)", "16.15", true},
		{"16.9", "16.10", false},
		{"16.16", "16.16", false},
		{"16.16", "17.2", false}, // a newer major version, on purpose
		{"17beta1", "17beta1", false},
	} {
		info := readTOC(tocOf(c.server, c.tool))
		if info.objects != 1 || info.behind() != c.behind {
			t.Errorf("%s by %s: %+v", c.server, c.tool, info)
		}
	}
	if info := readTOC([]string{"; Archive created at", "1; 2 TABLE a"}); info.behind() || info.objects != 1 {
		t.Errorf("no version, nothing to say: %+v", info)
	}
}

func dumps(h *harness) (n int) {
	for _, s := range h.rec.list() {
		if s == "run pg_dump" {
			n++
		}
	}
	return n
}

func TestABackupMadeByToolsBehindTheServerIsMadeAgainWithNewerOnes(t *testing.T) {
	const image = "postgres:16-alpine"
	for _, c := range []struct {
		name  string
		pull  func(*fakeEngine) error
		dumps int
	}{
		{"a newer image", func(f *fakeEngine) error { f.toc = tocOf("16.16", "16.16"); return nil }, 2},
		{"no newer image yet", func(*fakeEngine) error { return nil }, 2},
		{"no registry", func(*fakeEngine) error { return errors.New("no route to host") }, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := newHarness(t, "version: 16", "")
			h.eng.present[image], h.eng.toc, h.eng.onPull = true, tocOf("16.16", "16.15"), c.pull
			if output, err := h.backup(); err != nil {
				t.Fatalf("a backup made with old tools is better than none: %v\n%s", err, output)
			}
			if !slices.Equal(h.eng.pulled, []string{image}) || dumps(h) != c.dumps {
				t.Errorf("pulled %v, %d dumps", h.eng.pulled, dumps(h))
			}
		})
	}
	t.Run("tools as recent as the server", func(t *testing.T) {
		h := newHarness(t, "version: 16", "")
		h.eng.present[image], h.eng.toc = true, tocOf("16.16", "16.16")
		if _, err := h.backup(); err != nil || len(h.eng.pulled) != 0 || dumps(h) != 1 {
			t.Errorf("%v, pulled %v, %d dumps", err, h.eng.pulled, dumps(h))
		}
	})
}

func TestABackupThatOldToolsMadeIsTestedInARecentPostgreSQL(t *testing.T) {
	h := newHarness(t, "version: 16", "")
	h.seed(testNow.AddDate(0, 0, -1), h.id)
	h.eng.present["postgres:16-alpine"], h.eng.toc = true, tocOf("16.16", "16.15")
	h.eng.createOut, h.eng.noCreate = []string{"ERROR:  permission denied to create database"}, true
	h.eng.asideOut = &result{1, []string{`pg_restore: error: could not execute query: ERROR:  unrecognized parameter "pg_attver"`}}
	h.eng.onPull = func(f *fakeEngine) error { f.asideOut = &result{0, []string{"public.users|42"}}; return nil }
	got, err := h.startTest(RestoreTestRequest{Identity: h.id.String()})
	if err != nil || got.Status != store.TestPassed {
		t.Fatalf("%+v %v", got, err)
	}
}
