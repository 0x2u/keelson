package deploy

import (
	"context"
	"errors"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/store"
)

// kept reads the past logs of a service: what each says it is, and its lines.
func (r *rig) kept(ref model.Ref) (logs []pastlogs.Log, lines [][]string) {
	r.t.Helper()
	list, err := r.past.List(ref)
	if err != nil {
		r.t.Fatal(err)
	}
	for _, l := range list {
		_, got, _, err := r.past.Read(context.Background(), ref, l.ID, pastlogs.Query{Limit: 100, MaxBytes: 1 << 20})
		if err != nil {
			r.t.Fatal(err)
		}
		var text []string
		for _, x := range got {
			text = append(text, x.Line)
		}
		lines = append(lines, text)
	}
	return list, lines
}

func (r *rig) says(container string, lines ...string) {
	r.dk.mu.Lock()
	defer r.dk.mu.Unlock()
	r.dk.find(container).logs = lines
}

func TestTheLogOfAReplacedContainerIsKept(t *testing.T) {
	for _, tc := range []struct {
		name string
		ref  model.Ref
		v1   string
	}{
		{"switch", webRef, webV1},
		{"replace", workerRef, workerV1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newRig(t, shopYAML(shopOpts{}))
			first := r.deploy(tc.ref, Request{Tag: "v1"})
			wantStatus(t, first, store.StatusSucceeded)
			serving := r.state(tc.ref).Container
			r.says(serving, "listening", "payment refused")
			wantStatus(t, r.deploy(tc.ref, Request{Tag: "v2"}), store.StatusSucceeded)

			logs, lines := r.kept(tc.ref)
			if len(logs) != 1 || len(lines[0]) != 2 || lines[0][1] != "payment refused" {
				t.Fatalf("the log of v1: %+v %q", logs, lines)
			}
			if l := logs[0]; l.Version != tc.v1 || l.Deployment != first.ID {
				t.Errorf("it does not say what it is the log of: %+v", l)
			}
		})
	}
}

func TestTheLogOfAContainerThatFailedToStartIsKept(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.serve(webRef, webV1)
	r.dk.onStart = func(c *fakeContainer) {
		if c.image == webV2 {
			c.running, c.exitCode, c.logs = false, 1, []string{"cannot bind port"}
		}
	}
	d := r.deploy(webRef, Request{Tag: "v2"})
	wantStatus(t, d, store.StatusFailed)
	logs, lines := r.kept(webRef)
	if len(logs) != 1 || logs[0].Deployment != d.ID || lines[0][0] != "cannot bind port" {
		t.Errorf("%+v %q", logs, lines)
	}
}

func TestAnAdoptedContainerIsKeptUnderItsService(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	old := r.serve(webRef, webV1)
	r.dk.mu.Lock()
	r.dk.find(old).labels = nil // adopted in place: only the state says whose it is
	r.dk.find(old).logs = []string{"from before keelson"}
	r.dk.mu.Unlock()
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	logs, lines := r.kept(webRef)
	if len(logs) != 1 || logs[0].Deployment != "" || logs[0].Container != old || lines[0][0] != "from before keelson" {
		t.Errorf("%+v %q", logs, lines)
	}
}

type brokenPast struct{}

func (brokenPast) Keep(context.Context, model.Ref, pastlogs.Log, pastlogs.Reader) error {
	return errors.New("no space left on device")
}
func (brokenPast) Forget(model.Ref) error { return nil }

func TestALogThatCannotBeKeptDoesNotFailTheDeployment(t *testing.T) {
	r := newRig(t, shopYAML(shopOpts{}))
	r.e.o.PastLogs = brokenPast{}
	old := r.serve(webRef, webV1)
	wantStatus(t, r.deploy(webRef, Request{Tag: "v2"}), store.StatusSucceeded)
	if r.dk.container(old) != nil {
		t.Error("the previous container is still there")
	}
}

func TestRemovingAPreviewForgetsItsLogsAndNoOthers(t *testing.T) {
	r := newRig(t, previewDoc(""))
	r.putPreview(5, "v1")
	r.says(r.state(prRef("5")).Container, "preview five")
	r.putPreview(5, "v2")
	r.putPreview(6, "v1")
	r.says(r.state(prRef("6")).Container, "preview six")
	r.putPreview(6, "v2")
	if logs, _ := r.kept(prRef("5")); len(logs) != 1 {
		t.Fatalf("a redeployed preview keeps the log of its previous version: %+v", logs)
	}
	if err := r.e.RemovePreview(context.Background(), "shop", "previews", 5); err != nil {
		t.Fatal(err)
	}
	if logs, _ := r.kept(prRef("5")); len(logs) != 0 {
		t.Errorf("the logs of a removed environment stay: %+v", logs)
	}
	if logs, _ := r.kept(prRef("6")); len(logs) != 1 {
		t.Errorf("the logs of another environment went: %+v", logs)
	}
}
