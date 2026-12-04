package api

import (
	"context"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
)

// The rig's server is node-a. "site" is run by node-b and built here; "api" is run here and built on node-b.
const builtHereProject = `schema: 2
project: site
environments:
  production: {server: node-b}
services:
  web:
    kind: container
    image: ghcr.io/x/site
    build: {dockerfile: Dockerfile, on: node-a}
    run: {port: 3000}
`

const builtThereProject = `schema: 2
project: api
environments:
  production: {server: node-a}
services:
  web:
    kind: container
    image: ghcr.io/x/api
    build: {dockerfile: Dockerfile, on: node-b}
    run: {port: 3000}
`

func putProject(t *testing.T, r *rig, name, doc string) {
	t.Helper()
	if _, err := r.cfg.PutProject(context.Background(), name, []byte(doc), confmgr.Change{Actor: "test"}); err != nil {
		t.Fatalf("put %s: %v", name, err)
	}
}

func TestAServiceThisServerOnlyBuildsCanBeReadDeployedAndExportedButIsNeverListed(t *testing.T) {
	r := newRig(t)
	putProject(t, r, "site", builtHereProject)

	a := r.get("/v2/services/site%2Fweb@production")
	if a.status != 200 {
		t.Fatalf("a build-only service cannot be read: %d %s", a.status, a.body)
	}
	var v apitypes.ServiceView
	a.decode(t, &v)
	if !v.BuildOnly || v.BuildOn != "" {
		t.Errorf("view: build_only=%v build_on=%q", v.BuildOnly, v.BuildOn)
	}

	// It is not one of the services this server runs: no list shows it.
	var p apitypes.ProjectView
	r.get("/v2/projects/site").decode(t, &p)
	if len(p.Services) != 0 {
		t.Errorf("the project lists %d services of a server that only builds them", len(p.Services))
	}

	// The image it builds leaves through the artifact route, which needs to find the service.
	exp := r.sign("POST", "/v2/artifacts/export", apitypes.ArtifactParams{Ref: v.Ref, Version: "ghcr.io/x/site:" + sha40('a'), Kind: apitypes.ArtifactImage})
	if exp.status != 200 {
		t.Errorf("the image of a build-only service cannot be exported: %d %s", exp.status, exp.body)
	}
}

func TestAServiceBuiltElsewhereSaysWhereAndIsNotBuildOnly(t *testing.T) {
	r := newRig(t)
	putProject(t, r, "api", builtThereProject)

	var v apitypes.ServiceView
	a := r.get("/v2/services/api%2Fweb@production")
	if a.status != 200 {
		t.Fatalf("%d %s", a.status, a.body)
	}
	a.decode(t, &v)
	if v.BuildOn != "node-b" || v.BuildOnly {
		t.Errorf("view: build_on=%q build_only=%v", v.BuildOn, v.BuildOnly)
	}
	// A service without build.on says nothing: the dashboard builds it where it runs.
	var shop apitypes.ServiceView
	r.get("/v2/services/shop%2Fweb@production").decode(t, &shop)
	if shop.BuildOn != "" || shop.BuildOnly {
		t.Errorf("a service that builds where it runs: build_on=%q build_only=%v", shop.BuildOn, shop.BuildOnly)
	}
}

func sha40(c byte) string {
	b := make([]byte, 40)
	for i := range b {
		b[i] = c
	}
	return string(b)
}
