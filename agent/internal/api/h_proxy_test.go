package api

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

func TestAdoptionManagesTheRunningContainerInPlace(t *testing.T) {
	r := newRig(t)
	ref := model.Of("shop", "legacy", model.EnvProduction)
	a := r.sign("POST", "/v2/server/observed/legacy/adopt", apitypes.AdoptRequest{Ref: ref})
	if a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	st, err := r.deps.Store.GetServiceState(context.Background(), ref)
	if err != nil || st.Container != "legacy" {
		t.Errorf("the state of the adopted service: %+v %v", st, err)
	}
	if r.eng.count("adopt-in-place legacy "+ref.String()) != 1 {
		t.Errorf("calls %v", r.eng.calls)
	}
	if cur, _ := r.deps.Config.Server(); strings.Contains(cur.Content, "container: legacy") {
		t.Errorf("still observed:\n%s", cur.Content)
	}
	// It has no labels: its logs are those of the container its state names.
	if a := r.get("/v2/services/shop%2Flegacy/logs?follow=false"); a.status != 200 || !strings.Contains(string(a.body), "hello") {
		t.Errorf("logs: %d %s", a.status, a.body)
	}
}

func TestAnAdoptionThatCannotTakeOverTheContainerSaysTheFileStays(t *testing.T) {
	r := newRig(t)
	r.eng.adoptErr = errors.New("the container is gone")
	ref := model.Of("shop", "legacy", model.EnvProduction)
	a := r.sign("POST", "/v2/server/observed/legacy/adopt", apitypes.AdoptRequest{Ref: ref})
	if a.status != 409 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	if msg := a.errorBody(t).Error; !strings.Contains(msg, "written in the project's file") || !strings.Contains(msg, "the container is gone") {
		t.Errorf("message %q", msg)
	}
	if f, err := r.deps.Config.Project("shop"); err != nil || !strings.Contains(f.Content, "legacy:") {
		t.Errorf("the file lost the service: %v", err)
	}
	if cur, _ := r.deps.Config.Server(); !strings.Contains(cur.Content, "container: legacy") {
		t.Errorf("a container not taken over is still observed:\n%s", cur.Content)
	}
}

func TestAdoptionDeclaresTheSecretsItNeedsAtTheProject(t *testing.T) {
	file := "schema: 2\nproject: shop\nsecrets: [API_KEY, {name: other}]\nservices: {}\n"
	cases := []struct {
		name    string
		content string
		add     []string
		want    []any
		changed bool
	}{
		{"a new file declares them", "", []string{"B", "A"}, []any{"B", "A"}, true},
		{"the ones already declared are not repeated", file, []string{"API_KEY", "NEW"}, []any{"API_KEY", map[string]any{"name": "other"}, "NEW"}, true},
		{"nothing to add changes nothing", file, []string{"API_KEY"}, []any{"API_KEY", map[string]any{"name": "other"}}, false},
		{"no variable, no change", "", nil, nil, false},
	}
	for _, c := range cases {
		got, changed := projectSecretsWith(c.content, c.add)
		if changed != c.changed || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %v (changed %v), want %v (changed %v)", c.name, got, changed, c.want, c.changed)
		}
	}
}

func TestADeploymentCarriesTheSourceOfItsCommitAndNeverShowsItsToken(t *testing.T) {
	r := newRig(t)
	const token = "ghs_secret_installation_token"
	body := apitypes.DeployRequest{
		Sha:    strings.Repeat("a", 40),
		Source: &apitypes.SourceRef{URL: "https://api.github.com/repos/acme/shop/tarball/" + strings.Repeat("a", 40), Token: token},
	}
	a := r.sign("POST", "/v2/services/shop%2Fweb@production/deployments", body)
	if a.status != 202 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	r.eng.mu.Lock()
	got := r.eng.lastDeploy
	r.eng.mu.Unlock()
	if got.SHA != body.Sha || got.Source.URL != body.Source.URL || got.Source.Token != token {
		t.Errorf("the engine must receive the commit and where to download it: %+v", got)
	}
	if strings.Contains(string(a.body), token) {
		t.Error("the token must not come back in the answer")
	}
	audit := r.get("/v2/audit")
	if strings.Contains(r.logs.String(), token) {
		t.Error("the token must not be logged")
	}
	if strings.Contains(string(audit.body), token) {
		t.Error("the token must not be written in the audit log")
	}
}

func TestADeploymentOfAPublicRepositoryCarriesTheMarkAndNoToken(t *testing.T) {
	r := newRig(t)
	sha := strings.Repeat("b", 40)
	body := apitypes.DeployRequest{Sha: sha, Source: &apitypes.SourceRef{URL: "https://codeload.github.com/acme/shop/tar.gz/" + sha, Public: true}}
	a := r.sign("POST", "/v2/services/shop%2Fweb@production/deployments", body)
	if a.status != 202 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	r.eng.mu.Lock()
	got := r.eng.lastDeploy
	r.eng.mu.Unlock()
	if !got.Source.Public || got.Source.Token != "" || got.Source.URL != body.Source.URL {
		t.Errorf("the engine must receive the public mark and no token: %+v", got.Source)
	}
}
