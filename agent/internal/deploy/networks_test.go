package deploy

import (
	"context"
	"errors"
	"maps"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/build"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// fakeDatabases has every database service of a project on the platform's network, and records where it was attached.
type fakeDatabases struct {
	attached []string
	err      error
	// copies are the databases copied for a rehearsal, dropped how many of the copies are gone.
	copies  []string
	dropped int
	full    bool
	copyErr error
	// missing is what the URL answers until the database is made.
	missing error
}

func (f *fakeDatabases) URL(ref model.Ref, onHost bool) (string, error) {
	if f.missing != nil {
		return "", f.missing
	}
	host := "keelson-postgres:5432"
	if onHost {
		host = "127.0.0.1:5442"
	}
	return "postgresql://u:p@" + host + "/" + ref.Base(), nil
}
func (f *fakeDatabases) Network(model.Ref) string { return "keelson-postgres" }

// Rehearse makes the copy "copy", unless there is no room.
func (f *fakeDatabases) Rehearse(_ context.Context, ref model.Ref, out func(string)) (string, func() error, error) {
	if f.copyErr != nil {
		return "", nil, f.copyErr
	}
	if f.full {
		out("no room")
		return "", nil, nil
	}
	f.copies = append(f.copies, ref.Service)
	return "copy", func() error { f.dropped++; return nil }, nil
}
func (f *fakeDatabases) Attach(_ context.Context, network string, _ []model.Ref) error {
	f.attached = append(f.attached, network)
	return f.err
}

// networkProject is a service that uses a managed database and migrates it, with the given project key and run.network.
func networkProject(network, run string) string {
	p := "schema: 2\nproject: shop\n" + network + `
routes: [{host: shop.example.com, to: web}]
services:
  db: {kind: database, engine: postgres, managed: true}
  web:
    kind: container
    image: ghcr.io/x/web
    uses: [{database: db, env: DATABASE_URL}]
    before_activate: [{name: migrate, run: {command: [migrate]}}]
    run:
      port: {container: 3000, host: [3000, 3001]}
      health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}
      soak: 1ms
      drain: 0s
`
	if run != "" {
		p += "      network: " + run + "\n"
	}
	if run != "host" {
		p = strings.Replace(p, "{container: 3000, host: [3000, 3001]}", "3000", 1)
	}
	return p
}

func TestWhereTheContainersOfAServiceRun(t *testing.T) {
	for _, tc := range []struct {
		name, network, run string
		// on is the network a container starts on, then the ones it joins.
		on       []string
		attached []string
	}{
		{name: "an older project keeps the shared bridge", on: []string{"", "keelson-postgres"}},
		{name: "shared says the same", network: "network: shared", on: []string{"", "keelson-postgres"}},
		{name: "a private project, where the database comes to it", network: "network: private", on: []string{"keelson-net-shop"}, attached: []string{"keelson-net-shop"}},
		{name: "the service's own network wins", network: "network: private", run: "edge", on: []string{"edge", "keelson-postgres"}},
		{name: "the host's network joins nothing", network: "network: private", run: "host", on: []string{"host"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRig(t, networkProject(tc.network, tc.run))
			dbs := &fakeDatabases{}
			r.e.o.Databases = dbs
			wantStatus(t, r.deploy(webRef, Request{Tag: "1"}), store.StatusSucceeded)

			var found bool
			for _, c := range r.dk.cs {
				found = true
				if !slices.Equal(c.networks, tc.on) {
					t.Errorf("%s is on %q, want %q", c.name, c.networks, tc.on)
				}
			}
			if !found {
				t.Fatal("no container")
			}
			// A migration that cannot reach what the service reaches is no migration.
			step := r.sr.reqs[0]
			if got := append([]string{step.Network}, step.ExtraNetworks...); !slices.Equal(got, tc.on) {
				t.Errorf("the step is on %q, want %q", got, tc.on)
			}
			// The name of the container means nothing on the host's network.
			host := "keelson-postgres:5432"
			if tc.run == "host" {
				host = "127.0.0.1:5442"
			}
			if url := step.Env["DATABASE_URL"]; !strings.Contains(url, host) {
				t.Errorf("the database is given at %q, want %s", url, host)
			}
			if !slices.Equal(dbs.attached, tc.attached) {
				t.Errorf("databases attached to %q, want %q", dbs.attached, tc.attached)
			}
			if _, made := r.dk.networks["keelson-net-shop"]; made != (len(tc.attached) > 0) {
				t.Errorf("networks made: %v", r.dk.networks)
			}
		})
	}
}

func TestAPrivateNetworkThatCannotBeMadeChangesNothing(t *testing.T) {
	r := newRig(t, networkProject("network: private", ""))
	r.e.o.Databases = &fakeDatabases{}
	r.dk.networkErr = errors.New("all predefined address pools have been fully subnetted")
	d := r.deploy(webRef, Request{Tag: "1"})
	wantStatus(t, d, store.StatusFailed)
	if !strings.Contains(d.Error, "docker network prune") {
		t.Errorf("the error does not say what to do: %s", d.Error)
	}
	if len(r.dk.cs) != 0 || len(r.sr.reqs) != 0 {
		t.Error("something ran without its network")
	}

	r.dk.networkErr = nil
	r.e.o.Databases = &fakeDatabases{err: errors.New("no such container")}
	wantStatus(t, r.deploy(webRef, Request{Tag: "1"}), store.StatusFailed)
}

func TestABuildReachesTheDatabasesWhereTheServiceDoes(t *testing.T) {
	for network, want := range map[string]string{"": "keelson-postgres", "network: private": "keelson-net-shop"} {
		p := strings.Replace(networkProject(network, ""), "    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    build: {dockerfile: Dockerfile, database: true}\n", 1)
		r := newRig(t, p)
		r.e.o.Databases = &fakeDatabases{}
		c := &containerActivator{e: r.e}
		in, err := r.e.instance(context.Background(), webRef)
		if err != nil {
			t.Fatal(err)
		}
		if got := c.buildDatabaseNetwork(in); got != want {
			t.Errorf("%q: %q, want %q", network, got, want)
		}
	}
}

// cacheProject is a web built by the CI and the Redis it uses, with previews.
const cacheProject = `schema: 2
project: shop
network: private
environments:
  production: {}
  previews: {from: production, per: pull_request, ttl: 1h, max: 2}
services:
  web:
    kind: container
    image: ghcr.io/x/web
    uses: [{service: cache, env: REDIS_URL}, {service: cache, env: {host: REDIS_HOST, port: REDIS_PORT}}]
    run: {health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
  cache:
    kind: container
    image: redis:8-alpine
    run: {strategy: replace, order: stop_first, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
`

func TestAServiceIsGivenTheAddressOfTheOneItUses(t *testing.T) {
	r := newRig(t, cacheProject)
	wantStatus(t, r.deploy(webRef, Request{Tag: "1"}), store.StatusSucceeded)
	for _, c := range r.dk.cs {
		if !slices.Contains(c.env, "REDIS_URL=redis://shop-cache:6379") || !slices.Contains(c.env, "REDIS_HOST=shop-cache") || !slices.Contains(c.env, "REDIS_PORT=6379") {
			t.Errorf("%s has %q", c.name, c.env)
		}
	}

	// The preview has its own, which runs the image its file names: the tag is the web's.
	r.putPreview(7, "pr-7")
	seen := map[string]string{}
	for _, c := range r.dk.cs {
		seen[c.labels[model.LabelService]+" "+c.labels[model.LabelEnv]] = c.name + " " + c.image
		if strings.HasPrefix(c.name, "shop-web-pr-7") && (!slices.Contains(c.env, "REDIS_URL=redis://shop-cache-pr-7:6379") || !slices.Contains(c.env, "REDIS_HOST=shop-cache-pr-7")) {
			t.Errorf("the preview has %q", c.env)
		}
	}
	if seen["cache pr-7"] != "shop-cache-pr-7 redis:8-alpine" || !strings.HasSuffix(seen["web pr-7"], " ghcr.io/x/web:pr-7") {
		t.Errorf("containers: %v", seen)
	}
}

// A pull request comes with the commit and where its code is: the web is built from it, the Redis has nothing to build.
func TestAPullRequestBuildsOnlyWhatHasABuild(t *testing.T) {
	doc := strings.Replace(cacheProject, "    image: ghcr.io/x/web\n", "    image: ghcr.io/x/web\n    build: {dockerfile: Dockerfile}\n", 1)
	r := newRig(t, strings.Replace(doc, "project: shop\n", "project: shop\nsource: {repo: x/web, branch: main}\n", 1))
	sha := strings.Repeat("ab", 20)
	res, err := r.e.PutPreview(context.Background(), "shop", "previews", 7,
		Request{SHA: sha, Source: build.Source{URL: "https://github.com/x/web/archive/" + sha + ".tar.gz"}})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, id := range res.DeploymentIDs {
		d := r.await(id)
		wantStatus(t, d, store.StatusSucceeded)
		got[d.Ref.Service] = d.Version
	}
	if want := map[string]string{"web": "ghcr.io/x/web:" + sha, "cache": "redis:8-alpine"}; !maps.Equal(got, want) || len(r.bd.reqs) != 1 {
		t.Errorf("deployed %v with %d builds, want %v with one", got, len(r.bd.reqs), want)
	}
}
