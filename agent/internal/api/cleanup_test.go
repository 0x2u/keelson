package api

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
)

type fakeBuilds struct{ busy bool }

func (f *fakeBuilds) QueueLength() int { return 0 }

func (f *fakeBuilds) Idle(fn func()) bool {
	if f.busy {
		return false
	}
	fn()
	return true
}

func TestCleanUpIsShownThenDoneAndAudited(t *testing.T) {
	r := newRig(t)
	builds := &fakeBuilds{}
	r.api.d.Builds = builds
	r.eng.unused = []docker.StoredImage{{ID: "sha256:old", Tags: []string{"ghcr.io/x/web:abc"}, Size: 40}, {ID: "sha256:stage", Size: 2}}

	var du apitypes.DiskUsage
	r.get("/v2/system/disk").decode(t, &du)
	if du.Cleanup == nil || len(du.Cleanup.Images) != 2 || du.Cleanup.ImageBytes != 42 || du.Cleanup.Images[1].Tags == nil {
		t.Fatalf("plan %+v", du.Cleanup)
	}

	ask := apitypes.CleanupRequest{Images: []string{"sha256:old"}, BuildCache: true}
	builds.busy = true
	if a := r.sign("POST", "/v2/system/cleanup", ask); a.status != http.StatusConflict || r.eng.count("cleanup") != 0 {
		t.Fatalf("while a build runs: %d %s, %v", a.status, a.body, r.eng.calls)
	}
	builds.busy = false
	a := r.sign("POST", "/v2/system/cleanup", ask)
	var res apitypes.CleanupResult
	a.decode(t, &res)
	if a.status != http.StatusOK || res != (apitypes.CleanupResult{Images: 1, ImageBytes: 100, BuildCacheBytes: 200}) {
		t.Fatalf("%d %s", a.status, a.body)
	}
	if !slices.Contains(r.eng.calls, "cleanup [sha256:old] true") {
		t.Errorf("calls %v", r.eng.calls)
	}
	entries, err := r.st.Audit(context.Background(), 50, 0)
	if err != nil {
		t.Fatal(err)
	}
	var detail string
	for _, e := range entries {
		if e.Action == "system.cleanup" && e.Status == http.StatusOK {
			detail = e.Detail
		}
	}
	if !strings.Contains(detail, "1 images") {
		t.Errorf("audit %q in %+v", detail, entries)
	}

	if a := r.sign("POST", "/v2/system/cleanup", apitypes.CleanupRequest{}); a.status != http.StatusBadRequest {
		t.Errorf("nothing asked: %d", a.status)
	}
	if a := r.send("POST", "/v2/system/cleanup", []byte(`{"build_cache":true}`), nil); a.status != http.StatusUnauthorized {
		t.Errorf("unsigned: %d", a.status)
	}

}
