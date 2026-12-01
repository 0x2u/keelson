package deploy

import (
	"archive/tar"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/proxy"
	"github.com/0x2u/keelson/agent/internal/store"
)

const siteV = "20260102T030405Z-abcdef1"

func sum(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }

type tarEntry struct {
	name, body, link string
	typ              byte
}

func makeTar(t *testing.T, es ...tarEntry) []byte {
	t.Helper()
	var b bytes.Buffer
	tw := tar.NewWriter(&b)
	for _, e := range es {
		h := &tar.Header{Name: e.name, Typeflag: e.typ, Mode: 0o644, Linkname: e.link}
		if h.Typeflag == 0 {
			h.Typeflag = tar.TypeReg
		}
		if h.Typeflag == tar.TypeReg {
			h.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(h); err != nil {
			t.Fatal(err)
		}
		if h.Typeflag == tar.TypeReg {
			tw.Write([]byte(e.body))
		}
	}
	tw.Close()
	return b.Bytes()
}

func (r *siteRig) importTar(ref model.Ref, version string, b []byte) error {
	return r.e.ImportVersion(context.Background(), ref, version, bytes.NewReader(b), sum(b))
}

func TestSiteVersionRoundTripsBetweenServers(t *testing.T) {
	src, dst := newSiteRig(t), newSiteRig(t)
	for _, ref := range []model.Ref{webProd, extProd} {
		v := src.ship(ref, "a")
		root := filepath.Join(sitesDir(src.e.o.DataDir, ref), v)
		os.MkdirAll(filepath.Join(root, "sub", "deep"), 0o755)
		os.WriteFile(filepath.Join(root, "sub", "deep", "x.txt"), []byte("deep"), 0o644)
		os.WriteFile(filepath.Join(root, "run.sh"), []byte("#!/bin/sh"), 0o755)
		os.MkdirAll(filepath.Join(root, "empty"), 0o755)

		var out bytes.Buffer
		if err := src.e.ExportVersion(context.Background(), ref, v, &out); err != nil {
			t.Fatalf("%s export: %v", ref, err)
		}
		if err := dst.e.ImportVersion(context.Background(), ref, v, bytes.NewReader(out.Bytes()), sum(out.Bytes())); err != nil {
			t.Fatalf("%s import: %v", ref, err)
		}
		got := filepath.Join(sitesDir(dst.e.o.DataDir, ref), v)
		want := dump(t, root)
		if have := dump(t, got); have != want {
			t.Fatalf("%s: imported tree differs:\n%s\nwant\n%s", ref, have, want)
		}
		if fi, _ := os.Stat(filepath.Join(got, "run.sh")); fi == nil || fi.Mode().Perm() != 0o755 {
			t.Errorf("%s: mode of run.sh not kept", ref)
		}
		if ok, _ := dst.st.BuiltHere(context.Background(), ref, v); !ok {
			t.Errorf("%s: import not recorded", ref)
		}
		// The imported version can be deployed, and imported twice is refused.
		if err := dst.importTar(ref, v, out.Bytes()); !errors.Is(err, ErrInvalidTarget) {
			t.Errorf("%s: second import: %v", ref, err)
		}
		wantStatus(t, dst.deploy(ref, Request{Version: v}), store.StatusSucceeded)
	}
}

// dump lists a tree with the content of its files.
func dump(t *testing.T, root string) string {
	t.Helper()
	var b strings.Builder
	filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		rel, _ := filepath.Rel(root, p)
		if d.IsDir() {
			b.WriteString(rel + "/\n")
			return nil
		}
		data, _ := os.ReadFile(p)
		b.WriteString(rel + "=" + string(data) + "\n")
		return nil
	})
	return b.String()
}

func TestSiteExportOnlyWhatThisServerHolds(t *testing.T) {
	r := newSiteRig(t)
	if err := r.e.ExportVersion(context.Background(), webProd, siteV, io.Discard); !errors.Is(err, ErrNoVersion) {
		t.Fatalf("unknown version: %v", err)
	}
	os.MkdirAll(filepath.Join(sitesDir(r.e.o.DataDir, webProd), siteV), 0o755)
	if err := r.e.ExportVersion(context.Background(), webProd, siteV, io.Discard); !errors.Is(err, ErrNoVersion) {
		t.Fatalf("a directory nobody recorded: %v", err)
	}
	if err := r.e.ExportVersion(context.Background(), webProd, "../x", io.Discard); !errors.Is(err, ErrInvalidTarget) {
		t.Fatalf("bad id: %v", err)
	}
}

func TestSiteImportRefusesUnsafeArchives(t *testing.T) {
	r := newSiteRig(t)
	cases := map[string][]tarEntry{
		"traversal":      {{name: "../evil", body: "x"}},
		"deep traversal": {{name: "a/../../evil", body: "x"}},
		"absolute":       {{name: "/etc/evil", body: "x"}},
		"symlink":        {{name: "l", typ: tar.TypeSymlink, link: "/etc/passwd"}},
		"hardlink":       {{name: "h", typ: tar.TypeLink, link: "x"}},
		"device":         {{name: "d", typ: tar.TypeChar}},
	}
	for name, es := range cases {
		err := r.importTar(webProd, siteV, makeTar(t, es...))
		if !errors.Is(err, ErrBadArchive) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := os.Stat(filepath.Join(r.e.o.DataDir, "sites", "evil")); err == nil {
		t.Error("an entry escaped")
	}
	if len(r.versions(webProd)) != 0 {
		t.Errorf("a refused import left a version: %v", r.versions(webProd))
	}
	if left := stagingLeft(t, sitesDir(r.e.o.DataDir, webProd)); len(left) != 0 {
		t.Errorf("staging left: %v", left)
	}
	if err := r.importTar(webProd, "latest", makeTar(t)); !errors.Is(err, ErrInvalidTarget) {
		t.Errorf("bad id: %v", err)
	}
}

func stagingLeft(t *testing.T, dir string) []string {
	t.Helper()
	es, _ := os.ReadDir(dir)
	var out []string
	for _, e := range es {
		if strings.HasPrefix(e.Name(), ".") {
			out = append(out, e.Name())
		}
	}
	return out
}

func TestSiteImportChecksumAndSize(t *testing.T) {
	r := newSiteRig(t)
	b := makeTar(t, tarEntry{name: "index.html", body: "hi"})
	err := r.e.ImportVersion(context.Background(), webProd, siteV, bytes.NewReader(b), sum([]byte("other")))
	if !errors.Is(err, ErrChecksum) {
		t.Fatalf("checksum: %v", err)
	}
	old := maxImportBytes
	t.Cleanup(func() { maxImportBytes = old })
	big := makeTar(t, tarEntry{name: "a", body: strings.Repeat("x", 600<<10)}, tarEntry{name: "b", body: strings.Repeat("x", 600<<10)})
	maxImportBytes = 1000 << 10
	if err := r.importTar(webProd, siteV, big); !errors.Is(err, ErrArchiveTooLarge) {
		t.Fatalf("content cap: %v", err)
	}
	maxImportBytes = 1 << 10
	if err := r.importTar(webProd, siteV, big); !errors.Is(err, ErrArchiveTooLarge) {
		t.Fatalf("archive cap: %v", err)
	}
	if len(r.versions(webProd)) != 0 || len(stagingLeft(t, sitesDir(r.e.o.DataDir, webProd))) != 0 {
		t.Fatal("a refused import left something")
	}
	maxImportBytes = old
	if err := r.importTar(webProd, siteV, b); err != nil {
		t.Fatalf("good import: %v", err)
	}
}

func TestSweepRemovesLeftoverStagingDirectories(t *testing.T) {
	r := newSiteRig(t)
	v := r.ship(webProd, "a")
	dir := sitesDir(r.e.o.DataDir, webProd)
	for _, n := range []string{".stage-123", ".staging-456", ".link-789"} {
		os.MkdirAll(filepath.Join(dir, n, "x"), 0o755)
	}
	if err := r.e.sweep(context.Background()); err != nil {
		t.Fatal(err)
	}
	if left := stagingLeft(t, dir); len(left) != 0 {
		t.Fatalf("left: %v", left)
	}
	if r.current(webProd) != v || len(r.versions(webProd)) != 1 {
		t.Fatalf("sweep touched a version: %v %s", r.versions(webProd), r.current(webProd))
	}
}

func TestDisabledSiteAnswersDown(t *testing.T) {
	for _, svc := range []string{"web", "ext"} {
		project := strings.Replace(sitesProject, "  "+svc+":\n    kind:", "  "+svc+":\n    enabled: false\n    kind:", 1)
		r := newRig(t, project)
		if err := r.e.Reconcile(context.Background()); err != nil {
			t.Fatal(err)
		}
		r.px.mu.Lock()
		d := r.px.applied[len(r.px.applied)-1]
		r.px.mu.Unlock()
		var found bool
		for _, v := range d.Vhosts {
			for _, h := range v.Hosts {
				if h == "example.com" {
					found = true
					if _, ok := v.Rules[0].Handler.(proxy.Down); !ok {
						t.Errorf("%s disabled: handler %T", svc, v.Rules[0].Handler)
					}
				}
			}
		}
		if !found {
			t.Errorf("%s: no vhost: %+v", svc, d.Vhosts)
		}
	}
}

func TestJobAndDatabaseRefuseControl(t *testing.T) {
	r := newSiteRig(t)
	ctx := context.Background()
	for _, ref := range []model.Ref{cronRef, dbRef} {
		for name, f := range map[string]func(context.Context, model.Ref) error{
			"start": r.e.StartService, "stop": r.e.StopService, "restart": r.e.RestartService,
		} {
			if err := f(ctx, ref); !errors.Is(err, ErrNotControllable) {
				t.Errorf("%s %s: %v", name, ref, err)
			}
		}
	}
	// Sites are not controlled either: the file stops them.
	if err := r.e.StopService(ctx, webProd); !errors.Is(err, ErrNotControllable) {
		t.Errorf("stop a static service: %v", err)
	}
}
