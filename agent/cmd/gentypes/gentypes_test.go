package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

const agentRoot = "../.."

func generated(t *testing.T) map[string]string {
	t.Helper()
	files, err := generate(agentRoot)
	if err != nil {
		t.Fatal(err)
	}
	return files
}

func TestOutputIsDeterministic(t *testing.T) {
	a, b := generated(t), generated(t)
	for name := range a {
		if a[name] != b[name] {
			t.Errorf("%s differs between two runs", name)
		}
	}
}

// The files in the repository are what the generator writes now: the Go types changed without regenerating fails here, as
// well as under -check.
func TestCheckedInFilesAreCurrent(t *testing.T) {
	for name, want := range generated(t) {
		have, err := os.ReadFile(filepath.Join(agentRoot, "..", "contract", name))
		if err != nil {
			t.Fatal(err)
		}
		if string(have) != want {
			t.Errorf("contract/%s is stale: run `cd agent && go run ./cmd/gentypes`", name)
		}
	}
}

func TestCheckFailsWhenAFileIsStale(t *testing.T) {
	dir := t.TempDir()
	if err := run(agentRoot, dir, false); err != nil {
		t.Fatal(err)
	}
	if err := run(agentRoot, dir, true); err != nil {
		t.Fatalf("a fresh directory must pass: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "types.ts"), []byte("// edited\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run(agentRoot, dir, true); err == nil {
		t.Fatal("a stale file must fail the check")
	}
	if err := run(agentRoot, filepath.Join(dir, "missing"), true); err == nil {
		t.Fatal("a missing file must fail the check")
	}
}

// Every type an endpoint, an event or the failure body names is declared in types.ts.
func TestEveryEndpointTypeIsDeclared(t *testing.T) {
	types := generated(t)["types.ts"]
	declared := func(name string) bool {
		return strings.Contains(types, "export interface "+name+" ") || strings.Contains(types, "export interface "+name+"<") ||
			strings.Contains(types, "export type "+name+" =")
	}
	check := func(where string, typ reflect.Type) {
		for typ != nil && (typ.Kind() == reflect.Ptr || typ.Kind() == reflect.Slice) {
			typ = typ.Elem()
		}
		if typ == nil {
			return
		}
		name := tsName(typ)
		if !declared(name) {
			t.Errorf("%s: %s is not declared in types.ts", where, name)
		}
	}
	for _, e := range apitypes.Endpoints {
		check(e.Key()+" query", e.Query)
		check(e.Key()+" request", e.Request)
		check(e.Key()+" response", e.Response)
	}
	for _, c := range apitypes.Common {
		check("common", c)
	}
	for et, p := range apitypes.EventPayloads {
		check("event "+string(et), p)
		if !strings.Contains(types, "  '"+string(et)+"': ") {
			t.Errorf("the event %s is not in ServerEventData", et)
		}
	}
}

func TestEveryEndpointIsInTheTable(t *testing.T) {
	endpoints := generated(t)["endpoints.ts"]
	for _, e := range apitypes.Endpoints {
		if !strings.Contains(endpoints, "  '"+e.Key()+"': {") {
			t.Errorf("%s is missing from endpoints.ts", e.Key())
		}
		if got := strings.Count(endpoints, "  '"+e.Key()+"': {"); got != 2 {
			t.Errorf("%s appears %d times in endpoints.ts, want 2 (the table and the types)", e.Key(), got)
		}
	}
}

func TestEndpointTypesAreExact(t *testing.T) {
	endpoints := generated(t)["endpoints.ts"]
	for _, want := range []string{
		"'GET /v2/info': { query: undefined; request: undefined; response: T.ServerInfo };",
		"'GET /v2/deployments': { query: T.DeploymentsQuery; request: undefined; response: T.Page<T.DeploymentSummary> };",
		"'POST /v2/services/{ref}/promote': { query: undefined; request: T.PromoteRequest; response: T.Deployment };",
		"'GET /v2/metrics': { query: undefined; request: undefined; response: Raw };",
		"'PUT /v2/artifacts/import': { query: T.ArtifactParams; request: Raw; response: T.ArtifactResult };",
		"'GET /v2/events': { query: T.EventsQuery; request: undefined; response: T.ServerEvent };",
		"'DELETE /v2/connections/{type}/{name}': { query: undefined; request: undefined; response: undefined };",
		"'GET /v2/delivery': { query: T.DeliveryQuery; request: undefined; response: T.Delivery };",
	} {
		if !strings.Contains(endpoints, want) {
			t.Errorf("endpoints.ts lacks %s", want)
		}
	}
	if !strings.Contains(endpoints, "    stream: true,\n") || !strings.Contains(endpoints, "    rawResponse: 'text/plain; version=0.0.4',\n") {
		t.Error("the stream flag or the raw media type is not written")
	}
}

func TestDocumentedTypesAndUnions(t *testing.T) {
	types := generated(t)["types.ts"]
	for _, want := range []string{
		"/** Page is one page of a list.",
		"export interface Page<T> {\n  items: T[];\n  next?: string;\n}",
		"export interface Deployment extends DeploymentSummary {",
		"export interface ServiceView extends Ref {",
		"  | 'live'\n",
		"/** StateStale: it serves and is healthy",
		"export type CapabilityState =",
		"export type ConnectionScope =",
		"export interface Delivery extends DeliveryScope {",
		"  change_failure_ratio: number | null;",
		"  path: (string | number)[];",
		"  value?: unknown;",
	} {
		if !strings.Contains(types, want) {
			t.Errorf("types.ts lacks %q", want)
		}
	}
}

func TestServerEventsAreTyped(t *testing.T) {
	types := generated(t)["types.ts"]
	for _, want := range []string{
		"export interface ServerEventData {",
		"  'deployment.created': DeploymentSummary;",
		"  'resync': undefined;",
		"export type TypedServerEvent = {",
	} {
		if !strings.Contains(types, want) {
			t.Errorf("types.ts lacks %q", want)
		}
	}
}

// ---- the translation of Go types, on small types of this package

type Mode string

type Inner struct {
	N int `json:"n"`
}

type Sample struct {
	Inner
	When     time.Time         `json:"when"`
	Maybe    *time.Time        `json:"maybe"`
	Optional *Inner            `json:"optional,omitempty"`
	Zero     string            `json:"zero,omitempty"`
	Tags     map[string]string `json:"tags"`
	List     []Inner           `json:"list"`
	Free     any               `json:"free"`
	Skipped  string            `json:"-"`
	private  string
	Odd      int `json:"odd-name"`
}

func TestTranslation(t *testing.T) {
	g := newGen(agentRoot, reflect.TypeFor[param]())
	if _, err := g.expr(reflect.TypeFor[Sample]()); err != nil {
		t.Fatal(err)
	}
	got := g.declarations()
	for _, want := range []string{
		"export interface Sample extends Inner {",
		"  when: string;",
		"  maybe: string | null;",
		"  optional?: Inner;",
		"  zero?: string;",
		"  tags: Record<string, string>;",
		"  list: Inner[];",
		"  free: unknown;",
		"  'odd-name': number;",
		"export interface Inner {\n  n: number;\n}",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Skipped") || strings.Contains(got, "private") {
		t.Error("a field that is skipped or private was written")
	}
}

type Untagged struct {
	A string
}

type Anonymous struct {
	A struct {
		B string `json:"b"`
	} `json:"a"`
}

type BadKeys struct {
	M map[int]string `json:"m"`
}

type Durable struct {
	D time.Duration `json:"d"`
}

func TestUnsupportedTypesAreRefused(t *testing.T) {
	for name, typ := range map[string]reflect.Type{
		"a field without a json tag": reflect.TypeFor[Untagged](),
		"an anonymous struct":        reflect.TypeFor[Anonymous](),
		"a map with other keys":      reflect.TypeFor[BadKeys](),
		"a time.Duration":            reflect.TypeFor[Durable](),
		"a channel":                  reflect.TypeFor[chan int](),
	} {
		g := newGen(agentRoot, reflect.TypeFor[param]())
		if _, err := g.expr(typ); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestTwoTypesWithOneNameAreRefused(t *testing.T) {
	saved := renames["model.Scope"]
	renames["model.Scope"] = renames["store.Scope"]
	defer func() { renames["model.Scope"] = saved }()
	if _, err := generate(agentRoot); err == nil || !strings.Contains(err.Error(), "both named DeliveryScope") {
		t.Fatalf("got %v, want a collision on DeliveryScope", err)
	}
}

func TestGenericWithoutATemplateIsRefused(t *testing.T) {
	g := newGen(agentRoot, reflect.TypeFor[param]())
	if _, err := g.expr(reflect.TypeFor[apitypes.Page[Inner]]()); err == nil {
		t.Fatal("a generic type with no template was accepted")
	}
}

func TestGenericInstancesFindTheirArgument(t *testing.T) {
	g := newGen(agentRoot, reflect.TypeFor[param](), reflect.TypeFor[apitypes.Page[param]]())
	g.qual = "T."
	got, err := g.expr(reflect.TypeFor[apitypes.Page[apitypes.Health]]())
	if err != nil {
		t.Fatal(err)
	}
	if got != "T.Page<T.Health>" {
		t.Fatalf("got %s", got)
	}
}

func TestJSDoc(t *testing.T) {
	if got := jsdoc("  ", "one line"); got != "  /** one line */\n" {
		t.Errorf("got %q", got)
	}
	if got := jsdoc("", "first\n\nsecond */ end"); got != "/**\n * first\n *\n * second *\\/ end\n */\n" {
		t.Errorf("got %q", got)
	}
	if jsdoc("", "") != "" {
		t.Error("an empty comment wrote something")
	}
}
