package deploy

import (
	"slices"
	"testing"
	"time"
)

func TestLeftoverPlanKeepsTheCacheOfOtherServicesAndRemovesOnlyStaleOnes(t *testing.T) {
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	fresh, old := now.Add(-time.Hour), now.Add(-30*24*time.Hour)
	claims := map[string][]string{
		"shop/web@production": {"sha256:web-deps", "sha256:web-stale", "sha256:gone"},
		"site/www@production": {"sha256:www-deps"},
	}
	dangling := map[string]time.Time{
		"sha256:web-deps":  old,   // reused by this build: its cache
		"sha256:web-stale": fresh, // left by an earlier build of web, not used now
		"sha256:www-deps":  old,   // another service's cache, however old
		"sha256:new":       fresh, // made by this build
		"sha256:by-hand":   old,   // nobody's, old
		"sha256:parallel":  fresh, // nobody's yet: another build going on
	}
	used := map[string]bool{"sha256:web-deps": true, "sha256:new": true}

	remove, next := leftoverPlan(claims, "shop/web@production", dangling, used, now)

	if want := []string{"sha256:by-hand", "sha256:web-stale"}; !slices.Equal(remove, want) {
		t.Fatalf("remove = %v, want %v", remove, want)
	}
	if want := []string{"sha256:new", "sha256:web-deps"}; !slices.Equal(next["shop/web@production"], want) {
		t.Fatalf("web keeps %v, want %v", next["shop/web@production"], want)
	}
	if want := []string{"sha256:www-deps"}; !slices.Equal(next["site/www@production"], want) {
		t.Fatalf("www keeps %v, want %v", next["site/www@production"], want)
	}
}

func TestLeftoverPlanNeverRemovesAnImageAnotherServiceAlsoClaims(t *testing.T) {
	now := time.Now()
	claims := map[string][]string{"a/x@p": {"sha256:shared"}, "b/y@p": {"sha256:shared"}}
	remove, next := leftoverPlan(claims, "a/x@p", map[string]time.Time{"sha256:shared": now.Add(-90 * 24 * time.Hour)}, map[string]bool{}, now)
	if len(remove) != 0 {
		t.Fatalf("removed %v, which b/y@p still claims", remove)
	}
	if len(next["a/x@p"]) != 0 || !slices.Equal(next["b/y@p"], []string{"sha256:shared"}) {
		t.Fatalf("next = %v", next)
	}
}

func TestBuildSeenReadsTheStepImagesAndNoticesACutOutput(t *testing.T) {
	s := &buildSeen{}
	for _, l := range []string{"Step 2/9 : WORKDIR /app", " ---> Using cache", " ---> 3b0c4f3f1a2e", "Successfully built 9f1e2d3c4b5a", " ---> Running in 0123456789ab"} {
		s.note("info", l)
	}
	if !s.ids["3b0c4f3f1a2e"] || len(s.ids) != 1 || s.partial {
		t.Fatalf("seen = %+v", s)
	}
	if shortID("sha256:3b0c4f3f1a2e5d6c7b8a") != "3b0c4f3f1a2e" {
		t.Fatal("shortID")
	}
	s.note("warn", "build output truncated: 120 lines omitted, the last 400 follow")
	if !s.partial {
		t.Fatal("a cut output is not noticed")
	}
}
