package model

import (
	"slices"
	"strings"
	"testing"
	"time"
)

const gatedDoc = `schema: 2
project: shop
environments:
  production: {}
  previews:
    from: production
    per: pull_request
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]
services:
  web:
    kind: container
    image: ghcr.io/x/web
    run:
      port: 3000
      vulnerabilities:
        block: high
        ignore:
          - id: CVE-2026-1234
            reason: not reachable, the parser is not exposed
            until: 2027-03-01
          - {id: GHSA-abcd-1234-wxyz, reason: dev only}
routes: [{host: shop.example.com, to: web}]
`

func gateOfService(t *testing.T, env *Env) *Vulnerabilities {
	t.Helper()
	return env.Services["web"].Spec.(*Container).Run.Vulnerabilities
}

func TestAcceptedVulnerabilitiesAreReadAndExpire(t *testing.T) {
	cfg := config(t, nodeA, gatedDoc)
	env, _ := cfg.Projects[0].Effective("production")
	gate := gateOfService(t, env)
	a := gate.Acceptance("cve-2026-1234")
	if a == nil || a.Until != "2027-03-01" {
		t.Fatalf("%+v", a)
	}
	for at, want := range map[string]bool{"2027-03-01T23:59:00Z": true, "2027-03-02T00:00:00Z": false} {
		now, err := time.Parse(time.RFC3339, at)
		if err != nil {
			t.Fatal(err)
		}
		if a.Holds(now) != want {
			t.Errorf("at %s: holds %v", at, !want)
		}
	}
	if gate.Acceptance("CVE-1") != nil || !gate.Acceptance("GHSA-abcd-1234-wxyz").Holds(time.Date(2999, 1, 1, 0, 0, 0, 0, time.UTC)) {
		t.Error("an entry without an end, or one that is not there")
	}
}

func TestPreviewsInheritTheGate(t *testing.T) {
	cfg := config(t, nodeA, gatedDoc)
	env, err := cfg.Projects[0].Instantiate("previews", 4)
	if err != nil {
		t.Fatal(err)
	}
	if g := gateOfService(t, env); g == nil || g.Block != "high" || len(g.Ignore) != 2 {
		t.Fatalf("%+v", g)
	}
}

func TestGatesImagesSeesAGateOfAnyEnvironment(t *testing.T) {
	plain := strings.Replace(gatedDoc, "        block: high\n", "", 1)
	if config(t, nodeA, plain).GatesImages() {
		t.Error("accepted vulnerabilities alone gate nothing")
	}
	if !config(t, nodeA, gatedDoc).GatesImages() {
		t.Error("the gate of the service")
	}
	onlyPreviews := strings.Replace(plain, "    routes: [{host: \"pr-{pr}.shop.example.com\", to: web}]\n",
		"    routes: [{host: \"pr-{pr}.shop.example.com\", to: web}]\n    services:\n      web: {run: {vulnerabilities: {block: critical}}}\n", 1)
	if !config(t, nodeA, onlyPreviews).GatesImages() {
		t.Error("a gate only the previews have")
	}
}

func TestAMistakeInVulnerabilitiesIsSaidWithItsLine(t *testing.T) {
	doc := strings.NewReplacer(
		"block: high", "block: medium\n        on_error: ignore",
		"id: CVE-2026-1234", "id: \"2026-1234\"",
		"until: 2027-03-01", "until: next month",
		"{id: GHSA-abcd-1234-wxyz, reason: dev only}", "{id: CVE-7-1, reason: \" \"}\n          - {id: cve-7-1, reason: again}\n          - {reason: no id}",
	).Replace(gatedDoc)
	_, issues := ParseProjects([]byte(doc), "p.yaml")
	var got []string
	for _, is := range issues {
		if is.Severity == SeverityError {
			if is.Line == 0 {
				t.Errorf("no line: %v", is)
			}
			got = append(got, is.Path[strings.Index(is.Path, "vulnerabilities"):]+" "+is.Code)
		}
	}
	slices.Sort(got)
	want := []string{
		"vulnerabilities.block bad_value",
		"vulnerabilities.ignore[0].id bad_value",
		"vulnerabilities.ignore[0].until bad_value",
		"vulnerabilities.ignore[1] required",
		"vulnerabilities.ignore[2].id duplicate",
		"vulnerabilities.ignore[3] required",
		"vulnerabilities.on_error bad_value",
	}
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("issues:\n%s", strings.Join(got, "\n"))
	}
}
