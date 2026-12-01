package secrets

import (
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestEffectivePrecedenceIsServerProjectEnvService(t *testing.T) {
	s := openStore(t)
	decl := []string{"A", "B", "C", "D", "E"}
	staging := model.Of("shop", "web", "staging")

	mustSet(t, s, ServerScope(), decl, map[string]string{"A": "server", "B": "server", "C": "server", "D": "server", "E": "server"})
	mustSet(t, s, ProjectScope("shop"), decl, map[string]string{"B": "project", "C": "project", "D": "project"})
	mustSet(t, s, EnvScope("shop", "staging"), decl, map[string]string{"C": "env", "D": "env"})
	mustSet(t, s, ServiceScope(staging), decl, map[string]string{"D": "service"})
	// Scopes that are not on the way: another environment, another service, another project, the build scope.
	mustSet(t, s, EnvScope("shop", "production"), decl, map[string]string{"A": "other-env"})
	mustSet(t, s, ServiceScope(model.Of("shop", "api", "staging")), decl, map[string]string{"A": "other-service"})
	mustSet(t, s, ProjectScope("blog"), decl, map[string]string{"A": "other-project"})
	mustSet(t, s, BuildScope(staging), nil, map[string]string{"A": "build"})

	eff, err := s.Effective(staging, decl[:4], "")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]struct {
		value string
		scope Scope
	}{
		"A": {"server", ServerScope()},
		"B": {"project", ProjectScope("shop")},
		"C": {"env", EnvScope("shop", "staging")},
		"D": {"service", ServiceScope(staging)},
	}
	if len(eff) != len(want) {
		t.Fatalf("only the declared names: got %d values (%v)", len(eff), eff)
	}
	for n, w := range want {
		got := eff[n]
		if got.Reveal() != w.value || got.Scope() != w.scope {
			t.Errorf("%s: %q from %s, want %q from %s", n, got.Reveal(), got.Scope(), w.value, w.scope)
		}
		if got.Updated().IsZero() {
			t.Errorf("%s has no update time", n)
		}
	}
	if _, ok := eff["E"]; ok {
		t.Error("a name the service does not list is not handed over")
	}
}

func TestEffectiveLeavesOutANameWithoutAValue(t *testing.T) {
	s := openStore(t)
	eff, err := s.Effective(shopWeb, []string{"NOWHERE"}, "")
	if err != nil || len(eff) != 0 {
		t.Fatalf("%v, %v", eff, err)
	}
}

func TestAnUnsetNameFallsBackToTheNextScope(t *testing.T) {
	s := openStore(t)
	d := []string{"A"}
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"A": "project"})
	mustSet(t, s, ServiceScope(shopWeb), d, map[string]string{"A": "service"})
	if err := s.Unset(ServiceScope(shopWeb), "A"); err != nil {
		t.Fatal(err)
	}
	eff, _ := s.Effective(shopWeb, d, "")
	if eff["A"].Reveal() != "project" || eff["A"].Scope() != ProjectScope("shop") {
		t.Errorf("got %q from %s", eff["A"].Reveal(), eff["A"].Scope())
	}
}

func TestAGeneratedEnvironmentGetsItsTemplatesPreviewScopeOnTopAndNothingOfItsSource(t *testing.T) {
	s := openStore(t)
	d := []string{"A", "B", "C"}
	pr := model.Of("shop", "web", "pr-12")
	// The environment the template copies is staging: none of its secrets may reach a preview.
	mustSet(t, s, EnvScope("shop", "staging"), d, map[string]string{"A": "staging-env", "B": "staging-env", "C": "staging-env"})
	mustSet(t, s, ServiceScope(model.Of("shop", "web", "staging")), d, map[string]string{"A": "staging-service"})
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"B": "project", "C": "project"})
	mustSet(t, s, PreviewScope("shop", "previews"), d, map[string]string{"C": "preview"})
	mustSet(t, s, PreviewScope("shop", "other"), d, map[string]string{"A": "other-template"})

	eff, err := s.Effective(pr, d, "previews")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := eff["A"]; ok {
		t.Errorf("a preview must not see the secrets of the environment it copies: %q", eff["A"].Reveal())
	}
	if eff["B"].Reveal() != "project" {
		t.Errorf("B = %q, the project's scope applies to every environment", eff["B"].Reveal())
	}
	if eff["C"].Reveal() != "preview" || eff["C"].Scope() != PreviewScope("shop", "previews") {
		t.Errorf("C = %q from %s, the preview scope has the last word", eff["C"].Reveal(), eff["C"].Scope())
	}
	// The same ref without a template does not read the preview scope.
	eff, _ = s.Effective(pr, d, "")
	if eff["C"].Reveal() != "project" {
		t.Errorf("without a template: C = %q", eff["C"].Reveal())
	}
}

func TestForStepKeepsOnlyTheNamesOfTheStep(t *testing.T) {
	s := openStore(t)
	d := []string{"A", "B", "C"}
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"A": "1", "B": "2", "C": "3"})
	eff, _ := s.Effective(shopWeb, d, "")
	got := ForStep(eff, []string{"B", "MISSING"})
	if len(got) != 1 || got["B"].Reveal() != "2" {
		t.Errorf("ForStep = %v", got)
	}
	if len(ForStep(eff, nil)) != 0 {
		t.Error("a step that lists nothing receives nothing")
	}
	if len(eff) != 3 {
		t.Error("ForStep must not touch its input")
	}
}

func TestInputsHash(t *testing.T) {
	s := openStore(t)
	d := []string{"A", "B"}
	conns := []string{"telegram/ops"}
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"A": "1", "B": "2"})

	hash := func(ref model.Ref, names []string, conns []string) string {
		t.Helper()
		eff, err := s.Effective(ref, names, "")
		if err != nil {
			t.Fatal(err)
		}
		h, err := s.InputsHash(ref, eff, conns)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	base := hash(shopWeb, d, conns)
	if base != hash(shopWeb, d, conns) {
		t.Error("the hash is stable")
	}
	if base != hash(shopWeb, []string{"B", "A"}, []string{"telegram/ops", "telegram/ops"}) {
		t.Error("the order of the inputs does not matter")
	}
	if len(base) != 64 {
		t.Errorf("hash %q", base)
	}
	if base == hash(model.Of("shop", "api", "production"), d, conns) {
		t.Error("the reference is part of the inputs")
	}

	// Writing the same value again is not a change.
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"A": "1"})
	if base != hash(shopWeb, d, conns) {
		t.Error("an unchanged value must not make the service stale")
	}
	// A new value does, in the same second or not.
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"A": "changed"})
	rotated := hash(shopWeb, d, conns)
	if rotated == base {
		t.Error("a rotated secret changes the hash")
	}
	// A more precise scope that takes over, with the same value, does too: the input is not the same.
	mustSet(t, s, ServiceScope(shopWeb), d, map[string]string{"A": "changed"})
	if hash(shopWeb, d, conns) == rotated {
		t.Error("a new winning scope changes the hash")
	}
	// A name that gets a value, or loses it.
	before := hash(shopWeb, []string{"A", "B", "C"}, conns)
	mustSet(t, s, ProjectScope("shop"), []string{"C"}, map[string]string{"C": "x"})
	if hash(shopWeb, []string{"A", "B", "C"}, conns) == before {
		t.Error("a name that gets a value changes the hash")
	}

	// The secret half of a connection: rotation changes it, an equal rewrite does not, and so does creation.
	c0 := hash(shopWeb, d, conns)
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	if hash(shopWeb, d, conns) != c0 {
		t.Error("rewriting a connection with the same secret changes nothing")
	}
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary + "2"}); err != nil {
		t.Fatal(err)
	}
	if hash(shopWeb, d, conns) == c0 {
		t.Error("rotating a connection changes the hash")
	}
	absent := hash(shopWeb, d, []string{"telegram/ops", "s3/backups"})
	if err := s.PutConnection("s3/backups", map[string]string{"secret_access_key": "k"}); err != nil {
		t.Fatal(err)
	}
	if hash(shopWeb, d, []string{"telegram/ops", "s3/backups"}) == absent {
		t.Error("creating a connection the service used to miss changes the hash")
	}
	if _, err := s.InputsHash(shopWeb, nil, []string{"../x"}); err == nil {
		t.Error("a bad connection name is an error")
	}
}

func TestInputsHashDoesNotDependOnAnyValue(t *testing.T) {
	// Two stores with different values and the same update times and scopes give the same hash: the hash is made of
	// names, scopes and times.
	a, b := openStore(t), openStore(t)
	d := []string{"A"}
	mustSet(t, a, ProjectScope("shop"), d, map[string]string{"A": "one"})
	mustSet(t, b, ProjectScope("shop"), d, map[string]string{"A": "two"})
	ea, _ := a.Effective(shopWeb, d, "")
	eb, _ := b.Effective(shopWeb, d, "")
	ha, _ := a.InputsHash(shopWeb, ea, nil)
	hb, _ := b.InputsHash(shopWeb, eb, nil)
	if ha != hb {
		t.Error("the hash is not a function of the values")
	}
}
