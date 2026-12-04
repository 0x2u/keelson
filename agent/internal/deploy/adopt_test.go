package deploy

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// adoptDocker gives the fake engine the details a real inspection has and the fake leaves out.
type adoptDocker struct {
	*fakeDocker
	details map[string]*docker.Detail
}

func (d *adoptDocker) Inspect(ctx context.Context, id string) (*docker.Detail, error) {
	if det, ok := d.details[id]; ok {
		return det, nil
	}
	return d.fakeDocker.Inspect(ctx, id)
}

// adoptRig is a server that lists three containers as observed: one that exists, one that does not, one that keelson
// manages.
func adoptRig(t *testing.T) (*rig, *adoptDocker) {
	t.Helper()
	r := newRig(t, webProject)
	srv, is := model.ParseServer([]byte("schema: 2\nserver: node-a\nobserved: [{container: legacy}, {container: ghost}, {container: shop-web}]\n"), "server.yaml")
	if srv == nil {
		t.Fatalf("server: %v", is)
	}
	r.e.cfg.Store(&model.Config{Server: srv, Projects: r.cfg.Projects})
	ad := &adoptDocker{fakeDocker: r.dk, details: map[string]*docker.Detail{}}
	r.e.eng = ad
	r.dk.seed("legacy", "ghcr.io/o/legacy:1.2", nil, 0)
	r.dk.seed("shop-web", "ghcr.io/x/web:v1", webRef.Labels(model.RoleService), 3000)
	r.dk.seed("unlisted", "redis:7", nil, 0)
	ad.details["legacy"] = &docker.Detail{
		Name: "legacy", Image: "ghcr.io/o/legacy:1.2",
		Env: []string{"PATH=/usr/bin", "API_TOKEN=supersecret", "TZ=UTC", "bad-name=1"},
		ConfiguredPorts: []docker.Port{
			{IP: "127.0.0.1", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
			{IP: "0.0.0.0", PrivatePort: 53, PublicPort: 5353, Type: "udp"},
			{PrivatePort: 9, Type: "tcp"},
		},
		Mounts: []docker.Mount{
			{Type: "bind", Source: "/srv/data", Destination: "/data"},
			{Type: "volume", Name: "cache", Source: "/var/lib/docker/volumes/cache/_data", Destination: "/cache", ReadOnly: true},
			{Type: "volume", Name: "Odd Name", Source: "/var/lib/docker/volumes/odd/_data", Destination: "/odd"},
			{Type: "tmpfs", Destination: "/run"},
		},
		RestartPolicy: "always",
		Cmd:           []string{"serve", "--port", "80"},
	}
	return r, ad
}

// A variable the image sets with the same value comes with the image: it is no secret of the service. One the container
// sets to another value is its own setting, and is declared.
func TestAdoptLeavesOutWhatTheImageSets(t *testing.T) {
	r, ad := adoptRig(t)
	ad.details["legacy"].ImageID = "sha256:legacy"
	r.dk.imageEnv = map[string][]string{"sha256:legacy": {"PATH=/usr/bin", "TZ=UTC", "API_TOKEN=change-me"}}
	sug, err := r.e.Adopt(context.Background(), "legacy", "shop", "legacy")
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(sug.Env, ","); got != "API_TOKEN" {
		t.Fatalf("declared %q: TZ comes from the image, API_TOKEN is overridden by the container", got)
	}
}

func TestObservedListsTheContainersTheFileAsksToWatch(t *testing.T) {
	r, _ := adoptRig(t)
	list, err := r.e.Observed(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 {
		t.Fatalf("list: %+v (a managed container is a service, not an observed one)", list)
	}
	if legacy := list[0]; legacy.Name != "legacy" || legacy.Image != "ghcr.io/o/legacy:1.2" || legacy.State != "running" || legacy.Missing {
		t.Errorf("legacy: %+v", legacy)
	}
	if ghost := list[1]; ghost.Name != "ghost" || !ghost.Missing {
		t.Errorf("ghost: %+v", ghost)
	}

	bare := newRig(t, webProject)
	if list, err := bare.e.Observed(context.Background()); err != nil || len(list) != 0 {
		t.Errorf("a server that observes nothing: %v %v", list, err)
	}
}

func TestAdoptSuggestsAServiceThatDescribesTheContainerWithoutItsValues(t *testing.T) {
	r, _ := adoptRig(t)
	sug, err := r.e.Adopt(context.Background(), "legacy", "shop", "legacy")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sug.YAML, "supersecret") || strings.Contains(sug.YAML, "UTC") {
		t.Errorf("a value of the container is in the suggestion:\n%s", sug.YAML)
	}
	if sug.Ref != model.Of("shop", "legacy", "production") || sug.Container != "legacy" {
		t.Errorf("ref %v container %q", sug.Ref, sug.Container)
	}
	if strings.Join(sug.Env, ",") != "API_TOKEN,TZ" {
		t.Errorf("env names %v: the ambient PATH and the name no secret can have are left out", sug.Env)
	}

	ct, ok := sug.Service.Spec.(*model.Container)
	if !ok || sug.Service.Kind != "container" || sug.Service.Name != "legacy" {
		t.Fatalf("service: %+v", sug.Service)
	}
	if ct.Image != "ghcr.io/o/legacy:1.2" || strings.Join(ct.Secrets, ",") != "API_TOKEN,TZ" || len(ct.Env) != 0 {
		t.Errorf("image %q secrets %v env %v", ct.Image, ct.Secrets, ct.Env)
	}
	run := ct.Run
	if run == nil {
		t.Fatal("no run block")
	}
	if got := strings.Join(run.Publish, " "); got != "127.0.0.1:8080:80 5353:53/udp" {
		t.Errorf("publish %q: the random port is left out", got)
	}
	if got := strings.Join(run.Volumes, " "); got != "/srv/data:/data /var/lib/docker/volumes/cache/_data:/cache:ro /var/lib/docker/volumes/odd/_data:/odd" {
		t.Errorf("volumes %q", got)
	}
	if run.Restart != "always" || strings.Join(run.Command, " ") != "serve --port 80" {
		t.Errorf("restart %q command %v", run.Restart, run.Command)
	}
	if run.Strategy != model.StrategyReplace || run.Order != model.OrderStopFirst {
		t.Errorf("strategy %q order %q: a fixed port is held by one container at a time", run.Strategy, run.Order)
	}

	text := strings.Join(sug.Warnings, "\n")
	for _, want := range []string{"bad-name", "9/tcp", `volume "cache" is bound by its location`, "Odd Name", "tmpfs", "secrets"} {
		if !strings.Contains(text, want) {
			t.Errorf("no warning about %q in:\n%s", want, text)
		}
	}
}

// The suggestion goes into the project's file as it is: a container with named volumes must give a file that validates
// (a named volume used to come out undeclared, and the adoption was refused).
func TestAdoptSuggestionIsAValidServiceAsItIs(t *testing.T) {
	r, _ := adoptRig(t)
	sug, err := r.e.Adopt(context.Background(), "legacy", "shop", "legacy")
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	b.WriteString("schema: 2\nproject: shop\nsecrets: [" + strings.Join(sug.Env, ", ") + "]\nservices:\n  legacy:\n")
	for _, line := range strings.Split(strings.TrimRight(sug.YAML, "\n"), "\n") {
		b.WriteString("    " + line + "\n")
	}
	if ps, is := model.ParseProjects([]byte(b.String()), "shop.yaml"); ps == nil {
		t.Fatalf("the adopted service does not validate: %v\n%s", is, b.String())
	}
}

func TestAdoptWritesNothingAndTouchesNothing(t *testing.T) {
	r, _ := adoptRig(t)
	before := r.dk.names()
	callsBefore := len(r.dk.calls)
	if _, err := r.e.Adopt(context.Background(), "legacy", "shop", "legacy"); err != nil {
		t.Fatal(err)
	}
	if got := r.dk.names(); strings.Join(got, ",") != strings.Join(before, ",") || len(r.dk.calls) != callsBefore {
		t.Error("the container was changed")
	}
}

func TestAdoptRefusesWhatCannotBeAdopted(t *testing.T) {
	r, _ := adoptRig(t)
	ctx := context.Background()
	for name, c := range map[string]struct {
		container, project, service string
		want                        error
	}{
		"not listed":      {"unlisted", "shop", "x", ErrNotObserved},
		"not there":       {"ghost", "shop", "x", ErrNoContainer},
		"managed":         {"shop-web", "shop", "x", ErrManaged},
		"unknown project": {"legacy", "nope", "x", ErrUnknownService},
	} {
		if _, err := r.e.Adopt(ctx, c.container, c.project, c.service); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	if _, err := r.e.Adopt(ctx, "legacy", "shop", "web"); err == nil || !strings.Contains(err.Error(), "already") {
		t.Errorf("a service name that is taken: %v", err)
	}
	if _, err := r.e.Adopt(ctx, "legacy", "shop", "Bad Name"); err == nil {
		t.Error("a bad service name was accepted")
	}
}

func TestAdoptAsksForTheImageWhenTheContainerHasOnlyAnId(t *testing.T) {
	r, ad := adoptRig(t)
	ad.details["legacy"].Image = "sha256:" + strings.Repeat("a", 64)
	sug, err := r.e.Adopt(context.Background(), "legacy", "shop", "legacy")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sug.YAML, "image:") || !strings.Contains(strings.Join(sug.Warnings, "\n"), "image id") {
		t.Errorf("yaml:\n%s\nwarnings: %v", sug.YAML, sug.Warnings)
	}
}

func TestAdoptSuggestsWhatTheContainerHasEvenWhenItIsPlain(t *testing.T) {
	r, ad := adoptRig(t)
	ad.details["legacy"] = &docker.Detail{Name: "legacy", Image: "redis:7"}
	sug, err := r.e.Adopt(context.Background(), "legacy", "shop", "cache")
	if err != nil {
		t.Fatal(err)
	}
	ct := sug.Service.Spec.(*model.Container)
	if ct.Image != "redis:7" || ct.Run == nil || ct.Run.Restart != "no" || len(ct.Run.Publish) != 0 {
		t.Errorf("image %q run %+v", ct.Image, ct.Run)
	}
}
