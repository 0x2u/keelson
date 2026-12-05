package api

import (
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/store"
)

// A container's roll out is answered typed, once: it leaves the raw detail, which keeps the rest.
func TestDeploymentGivesTheRolloutTyped(t *testing.T) {
	d := store.Deployment{ID: "d1", Kind: "container", Detail: []byte(`{"image":"ghcr.io/x/web:v2","rollout":{"strategy":"switch","order":"start_first","routed":true,"new":{"container":"web-d1","version":"v2","state":"serving","since":"2026-01-02T03:04:05Z"},"traffic":{"to":"new","percent":100,"since":"2026-01-02T03:04:05Z"},"canary":[],"transitions":[]}}`)}
	out := deploymentOf(d, nil)
	if out.Rollout == nil || out.Rollout.Strategy != apitypes.RolloutSwitch || out.Rollout.Traffic.To != apitypes.TrafficNew || out.Rollout.New.Container != "web-d1" {
		t.Fatalf("rollout %+v", out.Rollout)
	}
	if detail := string(out.Detail); strings.Contains(detail, "rollout") || !strings.Contains(detail, `"image":"ghcr.io/x/web:v2"`) {
		t.Errorf("detail %s", detail)
	}

	old := deploymentOf(store.Deployment{ID: "d0", Kind: "container", Detail: []byte(`{"image":"ghcr.io/x/web:v1"}`)}, nil)
	if old.Rollout != nil || string(old.Detail) != `{"image":"ghcr.io/x/web:v1"}` {
		t.Errorf("a deployment without a roll out: %+v, %s", old.Rollout, old.Detail)
	}
}
