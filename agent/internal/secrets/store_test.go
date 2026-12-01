package secrets

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

var t0 = time.Date(2026, 11, 25, 10, 0, 0, 0, time.UTC)

// canary is a value that must never show up in an error, a log line or a print.
const canary = "hunter2-CANARY-0123456789"

var shopWeb = model.Of("shop", "web", "production")

var deploySecret = []byte("deploy-secret-of-node-a")

func openAt(t *testing.T, dir string) *Store {
	t.Helper()
	s, err := Open(dir, deploySecret)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func openStore(t *testing.T) *Store {
	t.Helper()
	s := openAt(t, t.TempDir())
	clock(s, t0)
	return s
}

// clock makes the store's time deterministic: every call gives the next second after start.
func clock(s *Store, start time.Time) {
	var mu sync.Mutex
	now := start
	s.now = func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		now = now.Add(time.Second)
		return now
	}
}

func mustSet(t *testing.T, s *Store, scope Scope, declared []string, kv map[string]string) {
	t.Helper()
	if err := s.Set(scope, declared, kv); err != nil {
		t.Fatalf("Set %s: %v", scope, err)
	}
}

func assertMode(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	fi, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Mode().Perm() != want {
		t.Errorf("%s: mode %v, want %v", path, fi.Mode().Perm(), want)
	}
}

func TestValuesRoundTripThroughTheFile(t *testing.T) {
	s := openStore(t)
	values := map[string]string{
		"PLAIN":     "value",
		"EMPTY":     "",
		"SPACES":    "  padded  ",
		"MULTILINE": "-----BEGIN KEY-----\nline two\r\nline three\n-----END KEY-----\n",
		"QUOTES":    `he said "hi" and 'bye'`,
		"BACKSLASH": `C:\path\n and \u0041`,
		"EQUALS":    "a=b=c",
		"HASH":      "# not a comment",
		"META":      "\n#@ X 2020-01-01T00:00:00Z\nX=\"y\"",
		"HTML":      "<a href=\"x\">&amp;</a>",
		"UNICODE":   "héllo — 日本語 \u2028 end",
		"DOLLAR":    "$HOME ${X} `cmd`",
		"BIG":       strings.Repeat("x", MaxValueBytes),
	}
	declared := make([]string, 0, len(values))
	for n := range values {
		declared = append(declared, n)
	}
	// MaxScopeBytes bounds a scope: write the big one apart.
	big := map[string]string{"BIG": values["BIG"]}
	delete(values, "BIG")
	mustSet(t, s, ProjectScope("shop"), declared, values)
	mustSet(t, s, EnvScope("shop", "staging"), declared, big)

	got, err := s.Values(ProjectScope("shop"))
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range values {
		if got[k].Reveal() != want {
			t.Errorf("%s: got %q, want %q", k, got[k].Reveal(), want)
		}
	}
	got, err = s.Values(EnvScope("shop", "staging"))
	if err != nil || got["BIG"].Reveal() != big["BIG"] {
		t.Errorf("BIG did not round-trip (%v)", err)
	}

	raw, err := os.ReadFile(filepath.Join(s.root, "projects", "shop", "project.env"))
	if err != nil {
		t.Fatal(err)
	}
	for i, line := range strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n") {
		if !strings.HasPrefix(line, "#") && !strings.Contains(line, "=") {
			t.Errorf("line %d is not an assignment: %.40q", i+1, line)
		}
	}
}

func TestFilesAndDirectoriesArePrivate(t *testing.T) {
	s := openStore(t)
	decl := []string{"A"}
	mustSet(t, s, ServerScope(), decl, map[string]string{"A": "1"})
	mustSet(t, s, ServiceScope(shopWeb), decl, map[string]string{"A": "1"})
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	assertMode(t, s.root, 0o700)
	assertMode(t, s.connRoot, 0o700)
	assertMode(t, filepath.Join(s.root, "projects", "shop"), 0o700)
	assertMode(t, filepath.Join(s.root, "server.env"), 0o600)
	assertMode(t, filepath.Join(s.root, "projects", "shop", "service", "web@production.env"), 0o600)
	assertMode(t, filepath.Join(s.connRoot, "telegram"), 0o700)
	assertMode(t, filepath.Join(s.connRoot, "telegram", "ops"), 0o600)

	err := filepath.WalkDir(filepath.Dir(s.root), func(p string, d os.DirEntry, err error) error {
		if err == nil && strings.Contains(d.Name(), tmpMark) {
			t.Errorf("a temporary file remains: %s", p)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestOpenRestoresPermissionsAndRemovesLeftovers(t *testing.T) {
	dir := t.TempDir()
	s := openAt(t, dir)
	mustSet(t, s, ProjectScope("shop"), []string{"A"}, map[string]string{"A": "1"})
	if err := s.PutConnection("telegram/ops", map[string]string{"token": canary}); err != nil {
		t.Fatal(err)
	}
	scope := filepath.Join(s.root, "projects", "shop", "project.env")
	conn := filepath.Join(s.connRoot, "telegram", "ops")
	leftover := filepath.Join(s.root, "projects", "shop", "project.env.tmp-123")
	other := filepath.Join(s.root, "projects", "shop", "README")
	for _, p := range []string{leftover, other} {
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{scope, conn} {
		if err := os.Chmod(p, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{s.root, filepath.Join(s.root, "projects", "shop"), s.connRoot} {
		if err := os.Chmod(p, 0o755); err != nil {
			t.Fatal(err)
		}
	}

	s2 := openAt(t, dir)
	assertMode(t, s2.root, 0o700)
	assertMode(t, s2.connRoot, 0o700)
	assertMode(t, filepath.Join(s.root, "projects", "shop"), 0o700)
	assertMode(t, scope, 0o600)
	assertMode(t, conn, 0o600)
	if _, err := os.Stat(leftover); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("the leftover of an interrupted write must be removed: %v", err)
	}
	if _, err := os.Stat(other); err != nil {
		t.Errorf("a file that is not a temporary one must stay: %v", err)
	}
	if v, _ := s2.Values(ProjectScope("shop")); v["A"].Reveal() != "1" {
		t.Error("the values must survive a reopen")
	}
}

func TestReadFixesAFileCopiedInWithOpenPermissions(t *testing.T) {
	s := openStore(t)
	mustSet(t, s, ServerScope(), []string{"A"}, map[string]string{"A": "1"})
	p := filepath.Join(s.root, "server.env")
	if err := os.Chmod(p, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Values(ServerScope()); err != nil {
		t.Fatal(err)
	}
	assertMode(t, p, 0o600)
}

func TestAHandWrittenNameWithoutMetadataTakesTheModificationTime(t *testing.T) {
	s := openStore(t)
	p := filepath.Join(s.root, "server.env")
	if err := os.WriteFile(p, []byte(header+"\nA=\"1\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	mod := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	if err := os.Chtimes(p, mod, mod); err != nil {
		t.Fatal(err)
	}
	list, err := s.List(ServerScope())
	if err != nil || len(list) != 1 || !list[0].UpdatedAt.Equal(mod) {
		t.Fatalf("List = %+v, %v", list, err)
	}
}

func TestACorruptFileIsAnErrorThatNeverContainsAValue(t *testing.T) {
	cases := map[string]string{
		"no header":     "A=\"" + canary + "\"\n",
		"not json":      header + "\nA=" + canary + "\n",
		"bad name":      header + "\n1A=\"" + canary + "\"\n",
		"no equals":     header + "\n" + canary + "\n",
		"unterminated":  header + "\nA=\"" + canary + "\n",
		"trailing junk": header + "\nA=\"x\" " + canary + "\n",
	}
	for name, content := range cases {
		t.Run(name, func(t *testing.T) {
			s := openStore(t)
			p := filepath.Join(s.root, "server.env")
			if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
				t.Fatal(err)
			}
			_, err := s.Values(ServerScope())
			if err == nil {
				t.Fatal("a corrupt file must be an error: deploying without its secrets would be worse")
			}
			if strings.Contains(err.Error(), canary) {
				t.Errorf("the error contains the value: %v", err)
			}
			if _, err := s.Effective(shopWeb, []string{"A"}, ""); err == nil {
				t.Error("Effective must fail when a scope is unreadable")
			}
			if err := s.Set(ServerScope(), []string{"A"}, map[string]string{"A": "2"}); err == nil {
				t.Error("a write must not replace a file it could not read")
			}
		})
	}
}

func TestNamesThatCouldEscapeTheDirectoryAreRefused(t *testing.T) {
	s := openStore(t)
	bad := []string{"", "..", ".", "../x", "a/b", `a\b`, "a b", "A", "x\x00y", strings.Repeat("a", 64), "-a", "a.env", "a@b"}
	for _, n := range bad {
		scopes := []Scope{
			ProjectScope(n), EnvScope(n, "production"), EnvScope("shop", n), PreviewScope(n, "p"), PreviewScope("shop", n),
			ServiceScope(model.Ref{Project: n, Service: "web", Env: "production"}),
			ServiceScope(model.Ref{Project: "shop", Service: n, Env: "production"}),
			ServiceScope(model.Ref{Project: "shop", Service: "web", Env: n}),
			BuildScope(model.Ref{Project: "shop", Service: n, Env: "production"}),
		}
		for _, sc := range scopes {
			if err := s.Set(sc, []string{"A"}, map[string]string{"A": "1"}); !errors.Is(err, ErrBadName) {
				t.Errorf("Set %q: got %v, want ErrBadName", sc, err)
			}
			if _, err := s.List(sc); !errors.Is(err, ErrBadName) {
				t.Errorf("List %q: got %v", sc, err)
			}
			if _, err := s.Delete(sc); !errors.Is(err, ErrBadName) {
				t.Errorf("Delete %q: got %v", sc, err)
			}
			if _, err := s.Values(sc); !errors.Is(err, ErrBadName) {
				t.Errorf("Values %q: got %v", sc, err)
			}
		}
	}
	if err := s.Set(Scope{}, []string{"A"}, map[string]string{"A": "1"}); !errors.Is(err, ErrBadName) {
		t.Errorf("the zero Scope must be refused, got %v", err)
	}
	if _, err := s.Effective(model.Ref{Project: "../x", Service: "web", Env: "production"}, []string{"A"}, ""); !errors.Is(err, ErrBadName) {
		t.Errorf("Effective with a bad ref: %v", err)
	}
	for _, c := range []string{"", "x", "../x/y", "telegram/../ops", "telegram/a/b", "Telegram/ops", "telegram/", "/ops", "telegram/ops.json"} {
		if err := s.PutConnection(c, map[string]string{"token": "x"}); !errors.Is(err, ErrBadName) {
			t.Errorf("PutConnection(%q): got %v", c, err)
		}
		if _, err := s.Connection(c); !errors.Is(err, ErrBadName) {
			t.Errorf("Connection(%q): got %v", c, err)
		}
		if _, err := s.Fingerprint(c); !errors.Is(err, ErrBadName) {
			t.Errorf("Fingerprint(%q): got %v", c, err)
		}
		if _, err := s.DeleteConnection(c); !errors.Is(err, ErrBadName) {
			t.Errorf("DeleteConnection(%q): got %v", c, err)
		}
		if s.HasConnection(c) {
			t.Errorf("HasConnection(%q)", c)
		}
	}
	// Nothing was written anywhere: the data directory holds the two roots and nothing else.
	entries, _ := os.ReadDir(filepath.Dir(s.root))
	if len(entries) != 2 {
		t.Errorf("unexpected entries in the data directory: %v", entries)
	}
	if rest, _ := os.ReadDir(s.root); len(rest) != 0 {
		t.Errorf("unexpected entries in the secrets directory: %v", rest)
	}
}

func TestScopeStringRoundTrips(t *testing.T) {
	for _, sc := range []Scope{
		ServerScope(), ProjectScope("shop"), EnvScope("shop", "staging"), ServiceScope(shopWeb),
		PreviewScope("shop", "previews"), BuildScope(model.Of("shop", "web", "staging")),
	} {
		got, err := ParseScope(sc.String())
		if err != nil || got != sc {
			t.Errorf("ParseScope(%q) = %v, %v", sc, got, err)
		}
	}
	want := map[Scope]string{
		ServerScope():                    "server",
		ProjectScope("shop"):             "project:shop",
		EnvScope("shop", "staging"):      "env:shop/@staging",
		ServiceScope(shopWeb):            "service:shop/web@production",
		PreviewScope("shop", "previews"): "preview:shop/@previews",
	}
	for sc, s := range want {
		if sc.String() != s {
			t.Errorf("%#v prints %q, want %q", sc, sc.String(), s)
		}
	}
	for _, bad := range []string{"", "project", "project:", "project:../x", "env:shop", "env:shop/staging", "service:shop", "server:x", "other:shop", "preview:shop/@"} {
		if _, err := ParseScope(bad); err == nil {
			t.Errorf("ParseScope(%q) must fail", bad)
		}
	}
}

func TestOpenNeedsADeploySecret(t *testing.T) {
	for _, secret := range [][]byte{nil, {}} {
		if _, err := Open(t.TempDir(), secret); err == nil {
			t.Error("the fingerprints are keyed by the deploy secret: an empty one is refused")
		}
	}
}

func TestScopeIsTextAndJSON(t *testing.T) {
	in := Info{Name: "A", Scope: ServiceScope(shopWeb), UpdatedAt: t0}
	b, err := json.Marshal(in)
	if err != nil || !strings.Contains(string(b), `"scope":"service:shop/web@production"`) {
		t.Fatalf("%s, %v", b, err)
	}
	var out Info
	if err := json.Unmarshal(b, &out); err != nil || out != in || out.Scope.Kind() != KindService {
		t.Errorf("%+v, %v", out, err)
	}
	if err := json.Unmarshal([]byte(`{"scope":"project:../x"}`), &out); err == nil {
		t.Error("a scope that cannot name a file does not parse")
	}
}

func TestOnlyDeclaredNamesCanBeSetExceptInABuildScope(t *testing.T) {
	s := openStore(t)
	declared := []string{"SESSION_SECRET", "CRON_SECRET"}
	err := s.Set(ProjectScope("shop"), declared, map[string]string{"SESSION_SECRET": "a", "UNDECLARED": canary})
	var inv *InvalidError
	if !errors.As(err, &inv) || len(inv.Issues) != 1 || inv.Issues[0].Name != "UNDECLARED" || !strings.Contains(inv.Issues[0].Message, "not declared") {
		t.Fatalf("got %v", err)
	}
	if list, _ := s.List(ProjectScope("shop")); len(list) != 0 {
		t.Errorf("a refused change writes nothing, not even the valid part: %v", list)
	}
	mustSet(t, s, ProjectScope("shop"), declared, map[string]string{"SESSION_SECRET": "a"})
	// The build scope holds plain variables, declared or not.
	mustSet(t, s, BuildScope(shopWeb), nil, map[string]string{"NEXT_PUBLIC_URL": "https://x"})
	if list, _ := s.List(BuildScope(shopWeb)); len(list) != 1 || list[0].Name != "NEXT_PUBLIC_URL" {
		t.Errorf("build scope: %v", list)
	}
	// ... but the same naming rules apply to them.
	if err := s.Set(BuildScope(shopWeb), nil, map[string]string{"lower": "x"}); err == nil {
		t.Error("a build variable still needs a valid name")
	}
	if err := s.Set(BuildScope(shopWeb), nil, map[string]string{"PATH": "x"}); err == nil {
		t.Error("a build variable still may not be reserved")
	}
}

func TestValidationListsEveryProblemAndWritesNothing(t *testing.T) {
	s := openStore(t)
	mustSet(t, s, ProjectScope("shop"), []string{"KEEP"}, map[string]string{"KEEP": "1"})
	declared := []string{"OK", "lower", "9X", "PATH", "HOSTNAME", "KEELSON_TOKEN", "BIG", "NUL", "BOTH", "A-B"}
	_, err := s.Apply(ProjectScope("shop"), declared, Change{
		Set: map[string]string{
			"OK": "fine", "lower": "x", "9X": "x", "PATH": "x", "HOSTNAME": "x", "KEELSON_TOKEN": "x", "A-B": "x",
			"BIG": strings.Repeat("x", MaxValueBytes+1), "NUL": "a\x00b", "BOTH": "x",
		},
		Unset: []string{"BOTH", "bad name"},
	})
	var inv *InvalidError
	if !errors.As(err, &inv) {
		t.Fatalf("got %v", err)
	}
	got := map[string]bool{}
	for _, is := range inv.Issues {
		got[is.Name] = true
	}
	for _, n := range []string{"lower", "9X", "PATH", "HOSTNAME", "KEELSON_TOKEN", "A-B", "BIG", "NUL", "BOTH", "bad name"} {
		if !got[n] {
			t.Errorf("no issue for %q: %+v", n, inv.Issues)
		}
	}
	if got["OK"] {
		t.Error("a valid name is not an issue")
	}
	list, _ := s.List(ProjectScope("shop"))
	if len(list) != 1 || list[0].Name != "KEEP" {
		t.Errorf("nothing may be written: %v", list)
	}
}

func TestScopeLimits(t *testing.T) {
	s := openStore(t)
	declared := make([]string, 0, MaxKeys+1)
	many := map[string]string{}
	for i := range MaxKeys + 1 {
		n := fmt.Sprintf("K%03d", i)
		declared = append(declared, n)
		many[n] = "v"
	}
	err := s.Set(ProjectScope("shop"), declared, many)
	var inv *InvalidError
	if !errors.As(err, &inv) || !strings.Contains(inv.Issues[0].Message, "at most") {
		t.Fatalf("%d names: %v", len(many), err)
	}
	delete(many, "K000")
	mustSet(t, s, ProjectScope("shop"), declared, many)
	if err := s.Set(ProjectScope("shop"), append(declared, "ONE_MORE"), map[string]string{"ONE_MORE": "v"}); err == nil {
		t.Error("the 201st name must be refused")
	}

	big := map[string]string{}
	var names []string
	for i := range 9 {
		n := fmt.Sprintf("BIG%d", i)
		names = append(names, n)
		big[n] = strings.Repeat("x", MaxValueBytes)
	}
	err = s.Set(EnvScope("shop", "staging"), names, big)
	if !errors.As(err, &inv) || !strings.Contains(inv.Issues[0].Message, "KiB") {
		t.Errorf("a scope over %d KiB must be refused: %v", MaxScopeBytes>>10, err)
	}
}

func TestSetReportsWhatChangedAndAnUnchangedValueIsNotAChange(t *testing.T) {
	s := openStore(t)
	d := []string{"A", "B", "C"}
	res, err := s.Apply(ProjectScope("shop"), d, Change{Set: map[string]string{"A": "1", "B": "2"}})
	if err != nil || !slices.Equal(res.Changed, []string{"A", "B"}) || len(res.Removed) != 0 {
		t.Fatalf("%+v, %v", res, err)
	}
	before, _ := s.List(ProjectScope("shop"))

	res, err = s.Apply(ProjectScope("shop"), d, Change{Set: map[string]string{"A": "1", "B": "2"}})
	if err != nil || len(res.Changed) != 0 || len(res.Removed) != 0 {
		t.Fatalf("an identical change is no change: %+v, %v", res, err)
	}
	if after, _ := s.List(ProjectScope("shop")); !slices.Equal(before, after) {
		t.Errorf("an unchanged value keeps its time: %v -> %v", before, after)
	}

	res, err = s.Apply(ProjectScope("shop"), d, Change{Set: map[string]string{"B": "3", "C": "4"}, Unset: []string{"A", "ABSENT"}})
	if err != nil || !slices.Equal(res.Changed, []string{"B", "C"}) || !slices.Equal(res.Removed, []string{"A"}) {
		t.Fatalf("%+v, %v", res, err)
	}
	list, _ := s.List(ProjectScope("shop"))
	if len(list) != 2 || list[0].Name != "B" || list[1].Name != "C" {
		t.Fatalf("%v", list)
	}
	if !list[0].UpdatedAt.After(before[1].UpdatedAt) {
		t.Errorf("a changed value takes the new time: %v then %v", before[1].UpdatedAt, list[0].UpdatedAt)
	}
	if list[0].Scope != ProjectScope("shop") {
		t.Errorf("List reports the scope: %v", list[0].Scope)
	}
}

func TestUnsetRemovesAndAnEmptyScopeLeavesNoFile(t *testing.T) {
	s := openStore(t)
	mustSet(t, s, ProjectScope("shop"), []string{"A", "B"}, map[string]string{"A": "1", "B": "2"})
	if err := s.Unset(ProjectScope("shop"), "A"); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.List(ProjectScope("shop")); len(list) != 1 || list[0].Name != "B" {
		t.Fatalf("%v", list)
	}
	if err := s.Unset(ProjectScope("shop"), "B", "NEVER_SET"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(s.root, "projects", "shop", "project.env")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("an emptied scope has no file: %v", err)
	}
	if err := s.Unset(ProjectScope("shop"), "lower"); err == nil {
		t.Error("an invalid name is refused")
	}
}

func TestDeleteRemovesTheWholeScope(t *testing.T) {
	s := openStore(t)
	mustSet(t, s, ServerScope(), []string{"A"}, map[string]string{"A": "1"})
	if ok, err := s.Delete(ServerScope()); !ok || err != nil {
		t.Fatalf("Delete = %v, %v", ok, err)
	}
	if ok, err := s.Delete(ServerScope()); ok || err != nil {
		t.Fatalf("a second Delete finds nothing: %v, %v", ok, err)
	}
	if list, err := s.List(ServerScope()); err != nil || len(list) != 0 {
		t.Fatalf("%v, %v", list, err)
	}
}

func TestListNeverCarriesAValue(t *testing.T) {
	s := openStore(t)
	mustSet(t, s, ProjectScope("shop"), []string{"K"}, map[string]string{"K": canary})
	list, err := s.List(ProjectScope("shop"))
	if err != nil || len(list) != 1 {
		t.Fatal(list, err)
	}
	for _, shown := range []string{fmt.Sprintf("%v %+v %#v %s", list, list, list, list[0].Name)} {
		if strings.Contains(shown, canary) {
			t.Errorf("List leaks: %s", shown)
		}
	}
}

func TestReserveAddsToWhatCannotBeStored(t *testing.T) {
	s := openStore(t)
	if err := s.Set(ProjectScope("shop"), []string{"PORT"}, map[string]string{"PORT": "1"}); err != nil {
		t.Fatalf("PORT is free until the engine claims it: %v", err)
	}
	if err := s.Reserve("PORT", "the agent sets it"); err != nil {
		t.Fatal(err)
	}
	if err := s.Reserve("not valid", "x"); err == nil {
		t.Error("Reserve refuses a bad name")
	}
	if err := s.Set(EnvScope("shop", "staging"), []string{"PORT"}, map[string]string{"PORT": "1"}); err == nil {
		t.Error("a reserved name cannot be set")
	}
	if why := s.ReservedReason("PORT"); why != "the agent sets it" {
		t.Errorf("reason = %q", why)
	}
	// The value stored before the claim is left out of the environment of the container.
	eff, err := s.Effective(shopWeb, []string{"PORT"}, "")
	if err != nil || len(eff) != 0 {
		t.Errorf("Effective = %v, %v", eff, err)
	}
}

func TestConcurrentWritersLoseNoChangeAndReadersSeeWholeFiles(t *testing.T) {
	s := openAt(t, t.TempDir())
	const writers, perWriter = 8, 10
	var declared []string
	for w := range writers {
		for i := range perWriter {
			declared = append(declared, fmt.Sprintf("W%d_K%d", w, i))
		}
	}
	declared = append(declared, "SHARED")
	sc := ProjectScope("shop")

	stop := make(chan struct{})
	var readers sync.WaitGroup
	for range 4 {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				vals, err := s.Values(sc)
				if err != nil {
					t.Errorf("a reader saw a damaged file: %v", err)
					return
				}
				if v, ok := vals["SHARED"]; ok && !strings.HasPrefix(v.Reveal(), "v") {
					t.Errorf("a reader saw a torn value %q", v.Reveal())
					return
				}
			}
		}()
	}

	var writersDone sync.WaitGroup
	for w := range writers {
		writersDone.Add(1)
		go func() {
			defer writersDone.Done()
			for i := range perWriter {
				kv := map[string]string{fmt.Sprintf("W%d_K%d", w, i): strings.Repeat("x", 500), "SHARED": fmt.Sprintf("v%d-%d", w, i)}
				if err := s.Set(sc, declared, kv); err != nil {
					t.Errorf("writer %d: %v", w, err)
					return
				}
			}
		}()
	}
	writersDone.Wait()
	close(stop)
	readers.Wait()

	list, err := s.List(sc)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != writers*perWriter+1 {
		t.Errorf("%d names stored, want %d: a change was lost", len(list), writers*perWriter+1)
	}
	entries, _ := os.ReadDir(filepath.Join(s.root, "projects", "shop"))
	if len(entries) != 1 {
		t.Errorf("only the scope file may remain: %v", entries)
	}
}
