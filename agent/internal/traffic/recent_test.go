package traffic

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// What a new version is judged by: the requests that began after it took the traffic, of its service alone.
func TestRecentCountsTheRequestsThatBeganAfter(t *testing.T) {
	path := filepath.Join(t.TempDir(), "access.log")
	r := newRecorder(path, openStore(t))
	if _, _, ok := r.Recent(web, t0); ok {
		t.Error("nothing is read yet, and it says it knows")
	}
	now := time.Now().Truncate(time.Second)
	since := now.Add(-time.Minute)
	log := line(since.Add(-time.Second), "shop.example.com", "/", 500, 1) + // before
		line(since.Add(5*time.Second), "shop.example.com", "/slow", 502, 9000) + // began before, answered after
		line(since.Add(5*time.Second), "shop.example.com", "/", 200, 1) +
		line(since.Add(6*time.Second), "shop.example.com", "/pay", 500, 1) +
		line(since.Add(6*time.Second), "shop.example.com", "/none", 404, 1) +
		line(since.Add(6*time.Second), "x.preview.example.com", "/", 500, 1) + // another environment
		line(since.Add(6*time.Second), "old.example.com", "/", 500, 1) // a redirect, of no service
	if err := os.WriteFile(path, []byte(log), 0o644); err != nil {
		t.Fatal(err)
	}
	r.Cycle(ctx)
	if n, bad, ok := r.Recent(web, since); !ok || n != 3 || bad != 1 {
		t.Errorf("%d requests, %d errors, known %v: want 3, 1, true", n, bad, ok)
	}
	r.forgetRecent(now.Add(recentKept))
	if len(r.recent) != 0 {
		t.Errorf("still remembered: %v", r.recent)
	}
}
