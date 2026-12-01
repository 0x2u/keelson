package api

import (
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"reflect"
	"testing"
)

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
