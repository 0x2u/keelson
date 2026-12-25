package imagewatch

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestAPatchStaysWithinTheMinorVersion(t *testing.T) {
	tags := []string{"1.29.3", "1.29.4", "1.29.10", "1.29.11-alpine", "1.30.0", "2.0.0", "1.29", "1.30", "1.29.9-alpine"}
	for current, want := range map[string]string{
		"1.29.3":        "1.29.10",
		"1.29.10":       "",
		"1.29.3-alpine": "1.29.11-alpine",
		// "1.29" names a minor line: its patches come as rebuilds of it.
		"1.29":   "",
		"latest": "",
	} {
		if got := patchTag(current, tags); got != want {
			t.Errorf("%s: %q, want %q", current, got, want)
		}
	}
	if !Older("1.29.3", "1.29.4") || Older("1.29.4", "1.29.3") || Older("1.29", "1.29.4") || Older("latest", "latest") {
		t.Error("versions of different forms do not compare")
	}
}

// The images of the services that take their updates are looked at with the watch off, only those, with the digests an
// update is deployed by, and nothing is told.
func TestAFollowedImageIsLookedAtWhileTheWatchIsOff(t *testing.T) {
	r := newRig(t)
	r.on = false
	h := r.reg.host + "/"
	r.reg.digests = map[string]string{"web:1.29.3": sha("1"), "web:1.29.4": sha("2"), "web:1.31.0": sha("3"), "web:2.0.0": sha("4"), "db:16": sha("5")}
	r.reg.tags = map[string][]string{"web": {"1.29.3", "1.29.4", "1.31.0", "2.0.0"}}
	r.run("web", h+"web:1.29.3", "a", "1")
	r.run("db", h+"db:16", "b", "9")
	follows := []string{h + "web:1.29.3"}
	r.Follow(func(context.Context) []string { return follows })

	images := r.look(t)
	if len(images) != 1 || images[0].Name != h+"web:1.29.3" || r.State().Enabled {
		t.Fatalf("only the followed image is reported: %+v", images)
	}
	if slices.ContainsFunc(r.reg.asked, func(a string) bool { return strings.Contains(a, "db") }) {
		t.Errorf("an image nobody follows was asked about: %v", r.reg.asked)
	}
	o, ok := r.Offer(h + "web:1.29.3")
	want := Offer{CheckedAt: r.at, Digest: sha("1"), Patch: Tag{"1.29.4", sha("2")}, Minor: Tag{"1.31.0", sha("3")}, Major: "2.0.0"}
	if !ok || o != want {
		t.Fatalf("offer: %v %+v", ok, o)
	}
	if len(r.told) != 0 {
		t.Errorf("told with the watch off: %+v", r.told)
	}

	// The registry stops answering: what it said stays, with why.
	r.at = r.at.Add(25 * time.Hour)
	r.reg.down = true
	r.look(t)
	if o, ok := r.Offer(h + "web:1.29.3"); !ok || o.Error == "" || o.Patch.Digest != sha("2") {
		t.Errorf("after an error: %v %+v", ok, o)
	}

	follows = nil
	r.look(t)
	if _, ok := r.Offer(h + "web:1.29.3"); ok || len(r.State().Images) != 0 {
		t.Error("nothing is followed any more")
	}
}

// A policy turned on for an image the watch already asked about does not wait a day for the digests it needs.
func TestANewlyFollowedImageIsAskedAtOnce(t *testing.T) {
	r := newRig(t)
	h := r.reg.host + "/"
	r.reg.digests = map[string]string{"web:1.0.0": sha("1"), "web:1.0.1": sha("2")}
	r.reg.tags = map[string][]string{"web": {"1.0.0", "1.0.1"}}
	r.run("web", h+"web:1.0.0", "a", "1")
	var follows []string
	r.Follow(func(context.Context) []string { return follows })
	r.look(t)
	if _, ok := r.Offer(h + "web:1.0.0"); ok {
		t.Fatal("offered without being followed")
	}

	follows = []string{h + "web:1.0.0"}
	r.at = r.at.Add(time.Minute)
	r.look(t)
	if o, ok := r.Offer(h + "web:1.0.0"); !ok || o.Patch != (Tag{"1.0.1", sha("2")}) {
		t.Fatalf("offer: %v %+v", ok, o)
	}
	asked := len(r.reg.asked)
	r.at = r.at.Add(time.Minute)
	r.look(t)
	if len(r.reg.asked) != asked {
		t.Errorf("asked again within a day: %v", r.reg.asked[asked:])
	}
}

// The agent names the container of an update by tag and digest: the tag is still followed. Somebody else's digest is not.
func TestAContainerTheAgentDeployedByDigestKeepsItsTag(t *testing.T) {
	r := newRig(t)
	h := r.reg.host + "/"
	r.reg.digests = map[string]string{"web:1.0": sha("2")}
	r.reg.tags = map[string][]string{"web": {"1.0"}}
	r.run("shop-web-2", h+"web:1.0@"+sha("1"), "a", "1")
	r.eng.list[0].Labels = model.Ref{Project: "shop", Service: "web", Env: "production"}.Labels(model.RoleService)
	r.run("other", h+"api:1.0@"+sha("1"), "b", "1")

	got := map[string]Image{}
	for _, im := range r.look(t) {
		got[strings.TrimPrefix(im.Name, h)] = im
	}
	if im := got["web:1.0"]; !im.Rebuilt || im.Pinned {
		t.Errorf("the agent's own: %+v", got)
	}
	if im := got["api:1.0@"+sha("1")]; !im.Pinned {
		t.Errorf("another's: %+v", got)
	}
}
