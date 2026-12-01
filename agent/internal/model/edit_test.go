package model

import (
	"bytes"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const commented = `# the shop
schema: 2
project: shop # its name
source: {repo: example/shop, branch: main}

services:
  web:
    kind: container # a web server
    image: "ghcr.io/example/web"
    run:
      port: 3000
      # how long it is watched
      soak: 30s
  worker: {kind: container, image: ghcr.io/example/worker}
secrets: [A, B]
routes: [{host: shop.example.com, to: web}]
`

func mustOpen(t *testing.T, src string) *Document {
	t.Helper()
	d, err := OpenDocument([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func apply(t *testing.T, d *Document, ops ...Op) Issues {
	t.Helper()
	is, err := d.Apply(ops)
	if err != nil {
		t.Fatalf("Apply: %v %v", err, is)
	}
	return is
}

func set(path []any, v any) Op { return Op{Op: OpSet, Path: path, Value: v} }

func TestUntouchedDocumentsRenderAsRead(t *testing.T) {
	files := append(glob(t, "projects/*.yaml"), glob(t, "server.yaml")...)
	files = append(files, glob(t, "reserved/*.yaml")...)
	for _, f := range files {
		data := readExample(t, strings.TrimPrefix(f, examplesDir+"/"))
		d, err := OpenFile(data)
		if err != nil {
			t.Errorf("%s: %v", f, err)
			continue
		}
		if !bytes.Equal(d.Render(), data) {
			t.Errorf("%s: the render of an untouched file differs", filepath.Base(f))
		}
		if d.Hash() != hashOf(data) {
			t.Errorf("%s: hash", filepath.Base(f))
		}
	}
}

// An edit rewrites the document through the YAML tree: what it means must not change, for any of the examples.
func TestRewritingKeepsTheMeaningOfTheExamples(t *testing.T) {
	for _, f := range append(glob(t, "projects/*.yaml"), glob(t, "server.yaml")...) {
		data := readExample(t, strings.TrimPrefix(f, examplesDir+"/"))
		file, err := OpenFile(data)
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range file.Documents() {
			before, _ := d.Get()
			if err := d.Set([]string{"schema"}, 2); err != nil {
				t.Fatalf("%s: %v", filepath.Base(f), err)
			}
			after, _ := d.Get()
			if !reflect.DeepEqual(before, after) {
				t.Errorf("%s: the data changed by a rewrite", filepath.Base(f))
			}
			if errs := errorsOf(d.Validate()); len(errs) > 0 {
				t.Errorf("%s: invalid after a rewrite: %v", filepath.Base(f), errs)
			}
		}
		// Comments survive the rewrite.
		out := string(file.Render())
		for _, line := range strings.Split(string(data), "\n") {
			if i := strings.Index(line, " # "); i > 0 && strings.HasPrefix(strings.TrimSpace(line[i:]), "# scenario") {
				c := strings.TrimSpace(line[i:])
				if !strings.Contains(out, c) {
					t.Errorf("%s: comment %q lost", filepath.Base(f), c)
				}
			}
		}
	}
}

func TestOpenDocument(t *testing.T) {
	d := mustOpen(t, commented)
	if d.Kind() != DocProject || d.Name() != "shop" {
		t.Errorf("%s %q", d.Kind(), d.Name())
	}
	if s := mustOpen(t, "schema: 2\nserver: node-a\n"); s.Kind() != DocServer || s.Name() != "node-a" {
		t.Errorf("server: %s %q", s.Kind(), s.Name())
	}
	if s := mustOpen(t, "schema: 2\nplatform: {}\n"); s.Kind() != DocServer || s.Name() != "" {
		t.Errorf("a server without a name: %s %q", s.Kind(), s.Name())
	}
	if s := mustOpen(t, "schema: 2\nkind: project\nproject: p\n"); s.Kind() != DocProject {
		t.Errorf("kind: %s", s.Kind())
	}
	for name, src := range map[string]string{
		"empty":        "",
		"comments":     "# nothing\n",
		"list":         "- a\n- b\n",
		"scalar":       "hello\n",
		"two":          "schema: 2\nproject: a\n---\nschema: 2\nproject: b\n",
		"syntax error": "schema: 2\nproject: [a\n",
	} {
		if _, err := OpenDocument([]byte(src)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	_, err := OpenDocument([]byte("schema: 2\nservices: {\n"))
	var is Issues
	if !errors.As(err, &is) || is[0].Code != CodeSyntax {
		t.Errorf("a syntax error comes as issues: %v", err)
	}
}

func TestGet(t *testing.T) {
	d := mustOpen(t, commented)
	for _, c := range []struct {
		path []string
		want any
	}{
		{[]string{"project"}, "shop"},
		{[]string{"services", "web", "run", "port"}, 3000},
		{[]string{"services", "web", "run", "soak"}, "30s"},
		{[]string{"source", "repo"}, "example/shop"},
		{[]string{"secrets"}, []any{"A", "B"}},
		{[]string{"secrets", "1"}, "B"},
		{[]string{"services", "worker"}, map[string]any{"kind": "container", "image": "ghcr.io/example/worker"}},
	} {
		got, ok := d.Get(c.path...)
		if !ok || !reflect.DeepEqual(got, c.want) {
			t.Errorf("Get(%v) = %v %v, want %v", c.path, got, ok, c.want)
		}
	}
	for _, path := range [][]string{{"nope"}, {"services", "web", "run", "port", "x"}, {"secrets", "2"}, {"secrets", "x"}, {"project", "a"}} {
		if v, ok := d.Get(path...); ok {
			t.Errorf("Get(%v) = %v", path, v)
		}
	}
	if all, ok := d.Get(); !ok || all.(map[string]any)["project"] != "shop" {
		t.Errorf("the whole document: %v", all)
	}
}

func TestSetKeepsCommentsStyleAndOrder(t *testing.T) {
	d := mustOpen(t, commented)
	apply(t, d,
		set([]any{"services", "web", "run", "soak"}, "45s"),
		set([]any{"services", "web", "run", "drain"}, "2s"),
		set([]any{"services", "worker", "run"}, map[string]any{"strategy": "replace", "restart": "no"}),
		set([]any{"project"}, "shop"),
	)
	out := string(d.Render())
	for _, want := range []string{
		"# the shop\n", "project: shop # its name", "kind: container # a web server", `image: "ghcr.io/example/web"`,
		"source: {repo: example/shop, branch: main}", "# how long it is watched", "soak: 45s", "drain: 2s",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("%q is gone:\n%s", want, out)
		}
	}
	// drain follows soak? No: the schema orders stop_timeout, drain, soak, so drain goes before the soak that exists.
	if strings.Index(out, "drain: 2s") > strings.Index(out, "soak: 45s") {
		t.Errorf("drain belongs before soak:\n%s", out)
	}
	if !strings.Contains(out, "worker: {kind: container, image: ghcr.io/example/worker, run: {strategy: replace, restart: \"no\"}}") {
		t.Errorf("a key added to a flow mapping stays in flow style, the value in schema order:\n%s", out)
	}
	if v, _ := d.Get("services", "web", "run", "soak"); v != "45s" {
		t.Errorf("soak: %v", v)
	}
}

func TestNewKeysGoWhereTheSchemaPutsThem(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\nservices:\n  a: {kind: container, image: x}\nroutes: []\n")
	apply(t, d,
		set([]any{"source"}, map[string]any{"branch": "main", "repo": "a/b"}),
		set([]any{"enabled"}, true),
		set([]any{"secrets"}, []any{"K"}),
		set([]any{"services", "a", "run"}, map[string]any{"port": float64(80)}),
		set([]any{"services", "a", "build"}, map[string]any{"preset": "node"}),
		set([]any{"services", "a", "env"}, map[string]any{"B": "2", "A": "1"}),
		set([]any{"services", "a", "enabled"}, false),
	)
	var order []string
	for i := 0; i < len(d.top().Content); i += 2 {
		order = append(order, d.top().Content[i].Value)
	}
	if got := strings.Join(order, " "); got != "schema project enabled source services secrets routes" {
		t.Errorf("top level order: %s", got)
	}
	a := value(value(d.top(), "services"), "a")
	var svc []string
	for i := 0; i < len(a.Content); i += 2 {
		svc = append(svc, a.Content[i].Value)
	}
	// Common comes first (kind, enabled, ..., env), then the container's own keys (image, build, run).
	if got := strings.Join(svc, " "); got != "kind enabled env image build run" {
		t.Errorf("service order: %s", got)
	}
	// The map given in any order is written in the schema's order.
	src := value(d.top(), "source")
	if src.Content[0].Value != "repo" || src.Content[2].Value != "branch" {
		t.Errorf("source keys: %v", src.Content)
	}
	// What the schema does not know is written alphabetically, after.
	env := value(a, "env")
	if env.Content[0].Value != "A" || env.Content[2].Value != "B" {
		t.Errorf("env keys: %v", env.Content)
	}
}

func TestSetWritesTheTypesOfJSON(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\nsecrets: [A]\nservices:\n  a: {kind: container, image: x, run: {port: 80}}\n")
	var ops []Op
	if err := json.Unmarshal([]byte(`[
		{"op":"set","path":["services","a","run","port"],"value":8080},
		{"op":"set","path":["services","a","run","keep_images"],"value":1000000},
		{"op":"set","path":["services","a","env"],"value":{"PORT":"8080","DEBUG":"true","EMPTY":"","NAME":"x: y"}},
		{"op":"insert","path":["secrets"],"index":0,"value":"Z"}
	]`), &ops); err != nil {
		t.Fatal(err)
	}
	// keep_images is capped by validation, so only the rendering is looked at.
	next, err := d.clone()
	if err != nil {
		t.Fatal(err)
	}
	for _, op := range ops {
		if err := next.apply(op); err != nil {
			t.Fatal(err)
		}
	}
	out := string(next.Render())
	for _, want := range []string{"port: 8080", "keep_images: 1000000", `PORT: "8080"`, `DEBUG: "true"`, `EMPTY: ""`, `NAME: 'x: y'`} {
		if !strings.Contains(out, want) {
			t.Errorf("%q missing:\n%s", want, out)
		}
	}
	if strings.Contains(out, "e+") || strings.Contains(out, "8080.0") {
		t.Errorf("a whole number must stay whole:\n%s", out)
	}
	env, _ := next.Get("services", "a", "env")
	if !reflect.DeepEqual(env, map[string]any{"PORT": "8080", "DEBUG": "true", "EMPTY": "", "NAME": "x: y"}) {
		t.Errorf("env round trip: %v", env)
	}
}

func TestInsert(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\nsecrets: [B, C]\nservices:\n  a: {kind: container, image: x}\n")
	apply(t, d,
		Op{Op: OpInsert, Path: []any{"secrets"}, Index: 0, Value: "A"},
		Op{Op: OpInsert, Path: []any{"secrets"}, Index: -1, Value: "E"},
		Op{Op: OpInsert, Path: []any{"secrets"}, Index: 3, Value: "D"},
	)
	if v, _ := d.Get("secrets"); !reflect.DeepEqual(v, []any{"A", "B", "C", "D", "E"}) {
		t.Errorf("secrets: %v", v)
	}
	// A list that is not there is created, at its place in the schema.
	apply(t, d, Op{Op: OpInsert, Path: []any{"services", "a", "uses"}, Value: map[string]any{"connection": "variables/x"}})
	if v, _ := d.Get("services", "a", "uses"); !reflect.DeepEqual(v, []any{map[string]any{"connection": "variables/x"}}) {
		t.Errorf("uses: %v", v)
	}
	// A mapping into an empty flow list is not left on one line.
	e := mustOpen(t, "schema: 2\nproject: p\nroutes: []\nservices:\n  a: {kind: container, image: x, run: {port: 80}}\n")
	apply(t, e, Op{Op: OpInsert, Path: []any{"routes"}, Index: -1, Value: map[string]any{"to": "a", "host": "a.example.com"}})
	if out := string(e.Render()); !strings.Contains(out, "routes:\n  - host: a.example.com\n    to: a\n") {
		t.Errorf("first route:\n%s", out)
	}
}

func TestDeleteKeepsTheRest(t *testing.T) {
	d := mustOpen(t, commented)
	apply(t, d,
		Op{Op: OpDelete, Path: []any{"services", "web", "run", "soak"}},
		Op{Op: OpDelete, Path: []any{"services", "worker"}},
		Op{Op: OpDelete, Path: []any{"secrets", 0}},
		Op{Op: OpDelete, Path: []any{"source"}},
	)
	out := string(d.Render())
	for _, gone := range []string{"soak:", "worker", "- A", "source:"} {
		if strings.Contains(out, gone) {
			t.Errorf("%q is still there:\n%s", gone, out)
		}
	}
	for _, kept := range []string{"# the shop", "port: 3000", "kind: container # a web server", "secrets: [B]"} {
		if !strings.Contains(out, kept) {
			t.Errorf("%q is gone:\n%s", kept, out)
		}
	}
}

func TestApplyRefusesInvalidEditsAndChangesNothing(t *testing.T) {
	d := mustOpen(t, commented)
	text, hash := d.Render(), d.Hash()
	before, _ := d.Get()
	cases := []struct {
		name string
		ops  []Op
		code string
	}{
		{"unknown key", []Op{set([]any{"services", "web", "run", "soke"}, "1s")}, CodeUnknownKey},
		{"bad value", []Op{set([]any{"services", "web", "run", "soak"}, "-5s")}, CodeBadValue},
		{"a duration that is a number", []Op{set([]any{"services", "web", "run", "soak"}, float64(30))}, CodeBadValue},
		{"the second edit breaks what the first made", []Op{set([]any{"services", "web", "run", "drain"}, "1s"), set([]any{"services", "web", "run", "strategy"}, "replace")}, CodeConflict},
		{"deleting what is required", []Op{{Op: OpDelete, Path: []any{"services", "web", "image"}}}, CodeRequired},
		{"reserved", []Op{set([]any{"services", "web", "replicas"}, float64(3))}, CodeReserved},
		{"a reference that does not exist", []Op{{Op: OpInsert, Path: []any{"routes"}, Index: -1, Value: map[string]any{"host": "a.example.com", "to": "ghost"}}}, CodeReference},
	}
	for _, c := range cases {
		is, err := d.Apply(c.ops)
		if !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: err = %v, issues %v", c.name, err, is)
			continue
		}
		found := false
		for _, i := range is {
			if i.Code == c.code && i.Severity == SeverityError {
				found = true
				if i.Line == 0 {
					t.Errorf("%s: the issue has no line: %+v", c.name, i)
				}
			}
		}
		if !found {
			t.Errorf("%s: no %s issue in %v", c.name, c.code, is)
		}
		if !bytes.Equal(d.Render(), text) || d.Hash() != hash {
			t.Errorf("%s: the document changed", c.name)
		}
		if after, _ := d.Get(); !reflect.DeepEqual(before, after) {
			t.Errorf("%s: the data changed", c.name)
		}
	}
	// The document is still good for the next edit.
	apply(t, d, set([]any{"services", "web", "run", "soak"}, "1m"))
	if v, _ := d.Get("services", "web", "run", "soak"); v != "1m" {
		t.Errorf("soak: %v", v)
	}
}

func TestApplyLinesPointAtTheRenderedText(t *testing.T) {
	d := mustOpen(t, commented)
	is, err := d.Apply([]Op{set([]any{"services", "web", "run", "soke"}, "1s")})
	if !errors.Is(err, ErrInvalid) || len(is) != 1 {
		t.Fatalf("%v %v", err, is)
	}
	// What the client sees is what the edit would have rendered: the line is checked against that text.
	next, _ := d.clone()
	if err := next.apply(set([]any{"services", "web", "run", "soke"}, "1s")); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(next.Render()), "\n")
	if got := lines[is[0].Line-1]; !strings.Contains(got, "soke") {
		t.Errorf("line %d is %q", is[0].Line, got)
	}
}

func TestApplyIsAtomicOnBadOperations(t *testing.T) {
	d := mustOpen(t, commented)
	text := d.Render()
	for name, ops := range map[string][]Op{
		"delete a missing key":      {set([]any{"services", "web", "run", "soak"}, "1s"), {Op: OpDelete, Path: []any{"services", "ghost"}}},
		"unknown operation":         {{Op: "move", Path: []any{"project"}}},
		"empty path":                {{Op: OpSet, Value: 1}},
		"through a scalar":          {set([]any{"project", "x"}, "1")},
		"an index out of the list":  {{Op: OpInsert, Path: []any{"secrets"}, Index: 9, Value: "X"}},
		"a negative index":          {{Op: OpInsert, Path: []any{"secrets"}, Index: -2, Value: "X"}},
		"insert into a mapping":     {{Op: OpInsert, Path: []any{"services"}, Index: 0, Value: "X"}},
		"set past the list":         {set([]any{"secrets", 5}, "X")},
		"an index on a mapping":     {set([]any{"services", 0}, "X")},
		"a key on a list":           {set([]any{"secrets", "a"}, "X")},
		"a key that is not text":    {set([]any{"services", true}, "X")},
		"a fraction":                {set([]any{"secrets", 0.5}, "X")},
		"delete in a missing place": {{Op: OpDelete, Path: []any{"nothing", "here"}}},
	} {
		_, err := d.Apply(ops)
		var oe *OpError
		if !errors.As(err, &oe) {
			t.Errorf("%s: err = %v", name, err)
			continue
		}
		if !bytes.Equal(d.Render(), text) {
			t.Errorf("%s: the document changed", name)
		}
	}
	// The operation that failed is named.
	_, err := d.Apply([]Op{set([]any{"services", "web", "run", "soak"}, "1s"), {Op: OpDelete, Path: []any{"services", "ghost"}}})
	var oe *OpError
	if !errors.As(err, &oe) || oe.Index != 1 || !strings.Contains(err.Error(), "services.ghost") {
		t.Errorf("error: %v", err)
	}
}

func TestApplyNeverRenamesTheDocument(t *testing.T) {
	d := mustOpen(t, commented)
	text := d.Render()
	if _, err := d.Apply([]Op{set([]any{"project"}, "other")}); err == nil || !strings.Contains(err.Error(), "never changes") {
		t.Fatalf("err = %v", err)
	}
	if !bytes.Equal(d.Render(), text) {
		t.Error("the document changed")
	}
	if _, err := d.Apply([]Op{set([]any{"project"}, "shop")}); err != nil {
		t.Errorf("writing the same name is not a rename: %v", err)
	}
}

func TestApplyWarningsComeWithASuccess(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\n")
	is, err := d.Apply(nil)
	if err != nil || len(is) != 1 || is[0].Severity != SeverityWarning {
		t.Fatalf("a project without a service warns: %v %v", err, is)
	}
}

func TestApplyOnAServerFile(t *testing.T) {
	src := "# the node\nschema: 2\nserver: node-a\nplatform:\n  retention: {deployments: 50} # keep little\n"
	d := mustOpen(t, src)
	if d.Kind() != DocServer {
		t.Fatal(d.Kind())
	}
	text := d.Render()
	is, err := d.Apply([]Op{set([]any{"platform", "retention", "deployments"}, float64(0))})
	if !errors.Is(err, ErrInvalid) || !has(is, CodeBadValue, "at least 1") || is[0].Line == 0 {
		t.Fatalf("%v %v", err, is)
	}
	if !bytes.Equal(d.Render(), text) {
		t.Fatal("the server file changed")
	}
	apply(t, d,
		set([]any{"platform", "retention", "deployments"}, float64(100)),
		set([]any{"platform", "retention", "logs"}, "7d"),
		set([]any{"platform", "allow"}, []any{"host_steps"}),
		set([]any{"platform", "builds"}, map[string]any{"queue": float64(5), "parallel": float64(2)}),
		set([]any{"connections", "webhook/pager"}, map[string]any{"url": "https://hooks.example.com/x", "type": "webhook"}),
	)
	out := string(d.Render())
	for _, want := range []string{"# the node", "# keep little", "deployments: 100", "logs: 7d", "allow:\n    - host_steps", "parallel: 2", "queue: 5", "type: webhook\n    url:"} {
		if !strings.Contains(out, want) {
			t.Errorf("%q missing:\n%s", want, out)
		}
	}
	s, is := ParseServer(d.Render(), "")
	if s == nil || s.RetentionPolicy().Deployments != 100 {
		t.Fatalf("%v %v", s, is)
	}
	// The order of the platform is the schema's: allow before retention.
	if strings.Index(out, "allow:") > strings.Index(out, "retention:") {
		t.Errorf("order:\n%s", out)
	}
}

func TestAliasesAreReadButNeverEdited(t *testing.T) {
	src := "schema: 2\nproject: p\nservices:\n  a: &base {kind: container, image: x}\n  b: *base\n"
	d := mustOpen(t, src)
	if v, ok := d.Get("services", "b", "image"); !ok || v != "x" {
		t.Errorf("Get through an alias: %v %v", v, ok)
	}
	if _, err := d.Apply([]Op{set([]any{"services", "b", "image"}, "y")}); err == nil || !strings.Contains(err.Error(), "alias") {
		t.Errorf("err = %v", err)
	}
	apply(t, d, set([]any{"services", "a", "image"}, "y"))
	if out := string(d.Render()); !strings.Contains(out, "&base") || !strings.Contains(out, "*base") {
		t.Errorf("the anchor and its alias stay:\n%s", out)
	}
}

func TestNullValuesBecomeContainers(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\nservices:\n  a:\n    kind: container\n    image: x\n    run:\n")
	apply(t, d, set([]any{"services", "a", "run", "port"}, float64(80)))
	if v, _ := d.Get("services", "a", "run", "port"); v != 80 {
		t.Errorf("port: %v", v)
	}
}

func TestPatchesOfEnvironmentsAreEdited(t *testing.T) {
	d := mustOpen(t, "schema: 2\nproject: p\nenvironments:\n  production: {}\n  staging:\n    services:\n      a: {env: {X: \"1\"}}\nservices:\n  a: {kind: container, image: x}\n")
	apply(t, d,
		set([]any{"environments", "staging", "services", "a", "env", "Y"}, "2"),
		set([]any{"environments", "staging", "services", "a", "run", "stop_timeout"}, "5s"),
		set([]any{"environments", "staging", "server"}, "node-b"),
	)
	if v, _ := d.Get("environments", "staging", "services", "a", "env"); !reflect.DeepEqual(v, map[string]any{"X": "1", "Y": "2"}) {
		t.Errorf("env: %v", v)
	}
	if out := string(d.Render()); strings.Index(out, "server: node-b") > strings.Index(out, "services:\n      a:") {
		t.Errorf("server belongs before the patches:\n%s", out)
	}
}

func TestHashFollowsTheText(t *testing.T) {
	a, b := mustOpen(t, commented), mustOpen(t, commented)
	if a.Hash() != b.Hash() || len(a.Hash()) != 64 {
		t.Fatalf("%s %s", a.Hash(), b.Hash())
	}
	apply(t, a, set([]any{"services", "web", "run", "soak"}, "31s"))
	if a.Hash() == b.Hash() {
		t.Error("an edit must change the hash")
	}
	apply(t, a, set([]any{"services", "web", "run", "soak"}, "30s"))
	again := mustOpen(t, string(a.Render()))
	if a.Hash() != again.Hash() {
		t.Error("the hash is the hash of the rendered text")
	}
	// An empty edit changes nothing, not even the layout.
	c := mustOpen(t, commented)
	apply(t, c)
	if c.Hash() != b.Hash() {
		t.Error("an empty edit changed the document")
	}
}

func TestDirectEditsAreAtomicToo(t *testing.T) {
	d := mustOpen(t, commented)
	text := d.Render()
	if err := d.Set([]string{"services", "web", "run", "port", "deep", "er"}, "x"); err == nil {
		t.Fatal("accepted")
	}
	if err := d.Delete([]string{"nope"}); err == nil {
		t.Fatal("accepted")
	}
	if err := d.Insert([]string{"secrets"}, 7, "x"); err == nil {
		t.Fatal("accepted")
	}
	if !bytes.Equal(d.Render(), text) {
		t.Fatal("a failed edit changed the document")
	}
	// They do not validate: that is Apply's job.
	if err := d.Set([]string{"services", "web", "run", "soke"}, "1s"); err != nil {
		t.Fatal(err)
	}
	if errs := errorsOf(d.Validate()); len(errs) != 1 {
		t.Errorf("Validate: %v", errs)
	}
	if err := d.Delete([]string{"services", "web", "run", "soke"}); err != nil {
		t.Fatal(err)
	}
	if err := d.Insert([]string{"secrets"}, -1, "C"); err != nil {
		t.Fatal(err)
	}
	if v, _ := d.Get("secrets", "2"); v != "C" {
		t.Errorf("secrets: %v", v)
	}
}

func TestFileOfSeveralDocuments(t *testing.T) {
	src := "# first\nschema: 2\nproject: a\nservices:\n  s: {kind: container, image: x}\n---\nschema: 2\nproject: b\nservices:\n  s: {kind: container, image: y} # second\n"
	f, err := OpenFile([]byte(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(f.Documents()) != 2 || f.Project("a") == nil || f.Project("b") == nil || f.Project("c") != nil {
		t.Fatal("documents")
	}
	if !bytes.Equal(f.Render(), []byte(src)) || f.Hash() != hashOf([]byte(src)) {
		t.Fatal("an untouched file renders as read")
	}
	apply(t, f.Project("b"), set([]any{"services", "s", "image"}, "z"))
	out := string(f.Render())
	if !strings.Contains(out, "image: z} # second") || !strings.Contains(out, "# first") || strings.Count(out, "\n---\n") != 1 {
		t.Errorf("the file:\n%s", out)
	}
	ps, is := ParseProjects(f.Render(), "p.yaml")
	if ps == nil || len(ps) != 2 {
		t.Fatalf("%v %v", ps, is)
	}
	if f.Hash() == hashOf([]byte(src)) {
		t.Error("hash")
	}
	// An edit of one document does not touch the other's data.
	if v, _ := f.Project("a").Get("services", "s", "image"); v != "x" {
		t.Errorf("a: %v", v)
	}
}
