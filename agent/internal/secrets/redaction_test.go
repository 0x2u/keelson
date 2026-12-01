package secrets

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

var verbs = []string{"%v", "%+v", "%#v", "%s", "%q", "%x", "%X", "%d", "%t", "%10.3v", "%T"}

// sprintAll prints x with every verb of the list and with the helpers that wrap fmt.
func sprintAll(x any) string {
	var b strings.Builder
	for _, v := range verbs {
		b.WriteString(fmt.Sprintf(v, x))
		b.WriteByte('\n')
	}
	b.WriteString(fmt.Sprint(x))
	b.WriteString(fmt.Sprintln(x))
	return b.String()
}

func TestAValueIsRedactedEverywhere(t *testing.T) {
	v := NewValue(canary, ServiceScope(shopWeb), t0)
	holder := struct {
		Name  string
		Value Value
		Ptr   *Value
		List  []Value
		Map   map[string]Value
	}{"X", v, &v, []Value{v}, map[string]Value{"K": v}}

	for name, x := range map[string]any{
		"value": v, "pointer": &v, "slice": []Value{v}, "map": map[string]Value{"K": v}, "struct": holder, "struct pointer": &holder,
		"interface": any(v),
	} {
		if shown := sprintAll(x); strings.Contains(shown, canary) || strings.Contains(shown, hexOf(canary)) {
			t.Errorf("%s leaks through fmt:\n%s", name, shown)
		}
	}
	if v.String() != "[redacted]" || v.GoString() != "[redacted]" {
		t.Error("String and GoString")
	}
	if v.Reveal() != canary {
		t.Error("Reveal must still give the value")
	}

	for name, x := range map[string]any{"value": v, "map": map[string]Value{"K": v}, "struct": holder} {
		b, err := json.Marshal(x)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(b, []byte(canary)) {
			t.Errorf("%s leaks through JSON: %s", name, b)
		}
		b, err = json.MarshalIndent(x, "", " ")
		if err != nil || bytes.Contains(b, []byte(canary)) {
			t.Errorf("%s leaks through indented JSON: %s", name, b)
		}
	}
	if b, _ := v.MarshalText(); string(b) != "[redacted]" {
		t.Errorf("MarshalText = %q", b)
	}

	for name, handler := range map[string]func(*bytes.Buffer) slog.Handler{
		"text": func(b *bytes.Buffer) slog.Handler { return slog.NewTextHandler(b, nil) },
		"json": func(b *bytes.Buffer) slog.Handler { return slog.NewJSONHandler(b, nil) },
	} {
		var out bytes.Buffer
		slog.New(handler(&out)).Info("deploy", "secret", v, "all", map[string]Value{"K": v}, "holder", holder)
		if strings.Contains(out.String(), canary) {
			t.Errorf("a %s log line leaks: %s", name, out.String())
		}
	}
	err := fmt.Errorf("deploy failed: %w, %v", errors.New("x"), v)
	if strings.Contains(err.Error(), canary) {
		t.Error("an error built with a Value leaks")
	}
}

func hexOf(s string) string { return fmt.Sprintf("%x", s) }

func TestNothingThatIsExportedPrintsAValue(t *testing.T) {
	s := openStore(t)
	d := []string{"K"}
	mustSet(t, s, ProjectScope("shop"), d, map[string]string{"K": canary})
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutConnection("variables/queue", map[string]string{"QUEUE_URL": canary}); err != nil {
		t.Fatal(err)
	}
	list, _ := s.List(ProjectScope("shop"))
	conns, _ := s.ListConnections()
	eff, _ := s.Effective(shopWeb, d, "")
	vals, _ := s.Values(ProjectScope("shop"))
	conn, _ := s.Connection("telegram/ops")
	fields, _ := Fields(use("telegram/ops", nil), map[string]string{"chat_id": "1"}, conn)
	res, _ := s.Apply(ProjectScope("shop"), d, Change{Set: map[string]string{"K": canary + "2"}})
	fp, _ := s.Fingerprint("telegram/ops")
	hash, _ := s.InputsHash(shopWeb, eff, []string{"telegram/ops"})

	all := map[string]any{
		"store": s, "list": list, "connections": conns, "effective": eff, "values": vals, "connection": conn, "fields": fields,
		"result": res, "scope": ServiceScope(shopWeb), "change": Change{Set: map[string]string{"K": "v"}}, "for step": ForStep(eff, d),
		"fingerprint": fp, "hash": hash,
	}
	for name, x := range all {
		if shown := sprintAll(x); strings.Contains(shown, canary) {
			t.Errorf("%s prints a value:\n%s", name, shown)
		}
		if b, err := json.Marshal(x); err == nil && bytes.Contains(b, []byte(canary)) {
			t.Errorf("%s marshals a value: %s", name, b)
		}
	}
	// The key of the fingerprints is not printed either.
	if shown := sprintAll(s); strings.Contains(shown, fmt.Sprint(s.key)) || strings.Contains(shown, hexOf(string(s.key))) {
		t.Errorf("a Store prints its key: %s", shown)
	}
}

func TestNoErrorContainsAValue(t *testing.T) {
	s := openStore(t)
	big := canary + strings.Repeat("x", MaxValueBytes)
	attempts := map[string]error{}
	record := func(name string, err error) {
		if err == nil {
			t.Errorf("%s: expected an error", name)
		}
		attempts[name] = err
	}
	record("undeclared", s.Set(ProjectScope("shop"), nil, map[string]string{"X": canary}))
	record("bad name", s.Set(ProjectScope("shop"), []string{"x"}, map[string]string{"x": canary}))
	record("reserved", s.Set(ProjectScope("shop"), []string{"PATH"}, map[string]string{"PATH": canary}))
	record("too long", s.Set(ProjectScope("shop"), []string{"X"}, map[string]string{"X": big}))
	record("NUL", s.Set(ProjectScope("shop"), []string{"X"}, map[string]string{"X": canary + "\x00"}))
	record("bad scope", s.Set(ProjectScope("../"+canary), []string{"X"}, map[string]string{"X": canary}))
	record("telegram unknown field", s.PutConnection("telegram/ops", map[string]string{"token": canary, "nope": canary}))
	record("telegram plain field", s.PutConnection("telegram/ops", map[string]string{"chat_id": canary}))
	record("dashboard type", s.PutConnection("github/main", map[string]string{"token": canary}))
	record("variables name", s.PutConnection("variables/q", map[string]string{"bad name": canary}))
	record("variables too long", s.PutConnection("variables/q", map[string]string{"Q": big}))
	record("token field", s.PutConnection("token/t", map[string]string{"other": canary}))
	_, err := Fields(use("telegram/ops", map[string]string{"nope": "X"}), nil, map[string]Value{"token": secret(canary)})
	record("fields", err)
	_, err = Fields(use("token/npm", nil), nil, map[string]Value{TokenField: secret(canary)})
	record("fields token", err)
	for name, err := range attempts {
		if err != nil && strings.Contains(err.Error(), canary) {
			t.Errorf("%s: the error contains a value: %v", name, err)
		}
		var inv *InvalidError
		if errors.As(err, &inv) {
			if b, _ := json.Marshal(inv.Issues); bytes.Contains(b, []byte(canary)) {
				t.Errorf("%s: the issues contain a value: %s", name, b)
			}
			if strings.Contains(sprintAll(inv), canary) {
				t.Errorf("%s: printing the error leaks", name)
			}
		}
	}
}
