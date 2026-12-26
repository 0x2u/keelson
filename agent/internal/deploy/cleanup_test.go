package deploy

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

const builtProject = `schema: 2
project: shop
source: {repo: x/web}
environments:
  production: {server: node-a}
services:
  web:
    kind: container
    image: ghcr.io/x/web
    build: {dockerfile: Dockerfile}
    run:
      port: 3000
      keep_images: 1
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
`

// Only what Keelson built and nothing needs is offered: never an image someone pulled, built or tagged by hand.
func TestOnlyImagesKeelsonBuiltAndNothingNeedsAreUnused(t *testing.T) {
	r := newRig(t, builtProject)
	shaA, srcA := commit("a")
	shaB, srcB := commit("b")
	wantStatus(t, r.deploy(webRef, Request{SHA: shaA, Source: srcA}), store.StatusSucceeded)
	wantStatus(t, r.deploy(webRef, Request{SHA: shaB, Source: srcB}), store.StatusSucceeded)
	if err := r.e.writeLeftovers(map[string][]string{webRef.String(): {"sha256:stage", "sha256:pulled-stage"}}); err != nil {
		t.Fatal(err)
	}

	old := time.Now().Add(-48 * time.Hour).Unix()
	label := map[string]string{model.LabelBuilt: "true"}
	img := func(id string, tags ...string) docker.StoredImage {
		return docker.StoredImage{ID: id, Tags: tags, Created: old, Size: 100}
	}
	labelled := func(i docker.StoredImage) docker.StoredImage { i.Labels = label; return i }
	pulled := func(i docker.StoredImage) docker.StoredImage {
		i.Digests = []string{"ghcr.io/x/web@sha256:1"}
		return i
	}
	inUse := labelled(img("in-use", "keelson-local/gone:"+shaA))
	inUse.Used = true
	fresh := labelled(img("fresh", "keelson-local/gone:"+strings.Repeat("c", 40)))
	fresh.Created = time.Now().Unix()

	images := []docker.StoredImage{
		img("previous", "ghcr.io/x/web:"+shaA), // built here before the label existed, past keep_images
		img("serving", "ghcr.io/x/web:"+shaB),
		labelled(img("removed-service", "keelson-local/shop-api:"+shaA)),
		img("sha256:stage"),
		img("unclaimed-untagged"),
		pulled(img("sha256:pulled-stage")),
		pulled(img("pulled", "ghcr.io/x/web:"+strings.Repeat("d", 40))),
		img("by-hand", "keelson-local/shop-api:"+shaA), // neither labelled nor of a service that builds
		img("other-tag", "ghcr.io/x/web:latest"),
		labelled(img("kept-by-someone", "ghcr.io/x/web:"+strings.Repeat("e", 40), "mine/web:keep")),
		inUse, fresh,
	}
	unused, err := r.e.UnusedImages(context.Background(), images)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, i := range unused {
		got = append(got, i.ID)
	}
	if want := []string{"previous", "removed-service", "sha256:stage"}; !slices.Equal(got, want) {
		t.Errorf("unused %v, want %v", got, want)
	}

	// Only what was asked for goes, and only if it is still unused: an id that serves is not removed because it was asked.
	r.dk.calls = nil
	done, err := r.e.CleanUp(context.Background(), images, []string{"previous", "sha256:stage", "serving", "by-hand"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if done != (Cleaned{Images: 2, ImageBytes: 200}) {
		t.Errorf("cleaned %+v", done)
	}
	if want := []string{"rmi ghcr.io/x/web:" + shaA, "rmi sha256:stage"}; !slices.Equal(r.dk.calls, want) {
		t.Errorf("calls %v, want %v", r.dk.calls, want)
	}
}

func TestCleanUpPrunesTheBuildCacheOnlyWhenAsked(t *testing.T) {
	r := newRig(t, webProject)
	done, err := r.e.CleanUp(context.Background(), nil, nil, true)
	if err != nil || done.CacheBytes != 4096 || !slices.Contains(r.dk.calls, "build prune 0") {
		t.Errorf("%+v %v %v", done, err, r.dk.calls)
	}
	r.dk.failOp["build prune"] = errors.New("engine says no")
	if _, err := r.e.CleanUp(context.Background(), nil, nil, true); err == nil {
		t.Error("a prune the engine refused is an error")
	}
}

func TestDeploymentDurationsAreCountedByOutcome(t *testing.T) {
	r := newRig(t, webProject)
	all := r.e.Durations()
	if len(all) != len(outcomes) || all[0].Status != store.StatusSucceeded || all[0].Seconds != 0 {
		t.Fatalf("every outcome exists from the start: %+v", all)
	}
	start := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	at := func(status string, took time.Duration) {
		end := start.Add(took)
		r.e.durations.observe(store.Deployment{Status: status, StartedAt: &start, FinishedAt: &end})
	}
	at(store.StatusSucceeded, 30*time.Second) // a bound is inclusive
	at(store.StatusSucceeded, 2*time.Hour)    // above all
	at(store.StatusFailed, time.Second)
	r.e.durations.observe(store.Deployment{Status: store.StatusCancelled, FinishedAt: &start}) // never started
	for _, c := range r.e.Durations() {
		var n int64
		for _, b := range c.Buckets {
			n += b
		}
		switch c.Status {
		case store.StatusSucceeded:
			if n != 2 || c.Buckets[2] != 1 || c.Buckets[len(DurationBounds)] != 1 || c.Seconds != 7230 {
				t.Errorf("%+v", c)
			}
		case store.StatusFailed:
			if n != 1 || c.Buckets[0] != 1 {
				t.Errorf("%+v", c)
			}
		default:
			if n != 0 {
				t.Errorf("%+v", c)
			}
		}
	}

	d := r.deploy(webRef, Request{Tag: "v1"})
	wantStatus(t, d, store.StatusSucceeded)
	var n int64
	for _, b := range r.e.Durations()[0].Buckets {
		n += b
	}
	if n != 3 {
		t.Errorf("a deployment that ran is counted: %d", n)
	}
}
