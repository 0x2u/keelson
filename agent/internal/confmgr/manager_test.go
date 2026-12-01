package confmgr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

var ctx = context.Background()

const serverYAML = "schema: 2\nkind: server\nserver: node-a\n"

const serverHostSteps = serverYAML + "platform:\n  allow: [host_steps]\n"

const shopYAML = `schema: 2
project: shop
# the shop, as the team knows it
services:
  web:
    kind: container
    image: nginx:1   # pinned on purpose
    run: {port: 80}
routes:
  - {host: shop.example.com, to: web}
`

func projectYAML(name, host string) string {
	return fmt.Sprintf("schema: 2\nproject: %s\nservices:\n  web: {kind: container, image: nginx:1, run: {port: 80}}\nroutes:\n  - {host: %s, to: web}\n", name, host)
}

const hostStepYAML = `schema: 2
project: ops
services:
  web:
    kind: container
    image: nginx:1
    before_activate:
      - {name: prep, host: [ls]}
`

type fixture struct {
	t     *testing.T
	dir   string
	st    *store.Store
	m     *Manager
	clock time.Time
}

func newFixture(t *testing.T, server string, projects map[string]string, appliers ...Applier) *fixture {
	t.Helper()
	dir := t.TempDir()
	write(t, filepath.Join(dir, "server.yaml"), server)
	for n, c := range projects {
		write(t, filepath.Join(dir, "projects.d", n+".yaml"), c)
	}
	st, err := store.Open(filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	m, err := Open(dir, st, nil, appliers...)
	if err != nil {
		t.Fatal(err)
	}
	f := &fixture{t: t, dir: dir, st: st, m: m, clock: time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)}
	m.now = func() time.Time { f.clock = f.clock.Add(time.Second); return f.clock }
	return f
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func (f *fixture) read(rel string) string {
	f.t.Helper()
	b, err := os.ReadFile(filepath.Join(f.dir, rel))
	if err != nil {
		f.t.Fatal(err)
	}
	return string(b)
}

func (f *fixture) exists(rel string) bool {
	_, err := os.Stat(filepath.Join(f.dir, rel))
	return err == nil
}

func hasIssue(is model.Issues, code, sub string) bool {
	for _, i := range is {
		if i.Code == code && strings.Contains(i.Message, sub) {
			return true
		}
	}
	return false
}

func invalidOf(t *testing.T, err error) *InvalidError {
	t.Helper()
	var inv *InvalidError
	if !errors.As(err, &inv) {
		t.Fatalf("want *InvalidError, got %v", err)
	}
	return inv
}

// recorder is an Applier that logs what happens to it.
type recorder struct {
	name   string
	log    *[]string
	refuse error
}

func (r *recorder) Prepare(old, next *model.Config) (Commit, error) {
	if r.refuse != nil {
		*r.log = append(*r.log, r.name+":refused")
		return nil, r.refuse
	}
	*r.log = append(*r.log, r.name+":prepare")
	return &recorded{r}, nil
}

type recorded struct{ r *recorder }

func (c *recorded) Commit()   { *c.r.log = append(*c.r.log, c.r.name+":commit") }
func (c *recorded) Rollback() { *c.r.log = append(*c.r.log, c.r.name+":rollback") }

func TestOpenRecordsFirstVersions(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	if len(f.m.Current().Projects) != 1 {
		t.Fatalf("current: %+v", f.m.Current())
	}
	for scope, want := range map[string]string{"": serverYAML, "shop": shopYAML} {
		vs, err := f.m.Versions(ctx, scope, 10, 0)
		if err != nil || len(vs) != 1 || vs[0].Source != store.SourceStartup {
			t.Fatalf("scope %q: %+v %v", scope, vs, err)
		}
		v, _ := f.m.Version(ctx, vs[0].ID)
		if v.Content != want {
			t.Fatalf("scope %q content %q", scope, v.Content)
		}
	}
	// A second start on unchanged files adds nothing; an edit made while down is recorded as a file version.
	write(t, filepath.Join(f.dir, "projects.d", "shop.yaml"), shopYAML+"# edited\n")
	if _, err := Open(f.dir, f.st, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(f.dir, f.st, nil); err != nil {
		t.Fatal(err)
	}
	vs, _ := f.m.Versions(ctx, "shop", 10, 0)
	if len(vs) != 2 || vs[0].Source != store.SourceFile {
		t.Fatalf("%+v", vs)
	}
}

func TestOpenRefusesInvalidDirectory(t *testing.T) {
	dir := t.TempDir()
	write(t, filepath.Join(dir, "server.yaml"), serverYAML)
	write(t, filepath.Join(dir, "projects.d", "bad.yaml"), "schema: 2\nproject: bad\nservices: [\n")
	st, err := store.Open(filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	_, err = Open(dir, st, nil)
	inv := invalidOf(t, err)
	if len(inv.Issues) == 0 || inv.Issues[0].File != filepath.Join("projects.d", "bad.yaml") {
		t.Fatalf("%+v", inv.Issues)
	}
}

func TestPutProjectCreatesAndRecords(t *testing.T) {
	f := newFixture(t, serverYAML, nil)
	out, err := f.m.PutProject(ctx, "shop", []byte(shopYAML), Change{Actor: "ana", Comment: "first"})
	if err != nil {
		t.Fatal(err)
	}
	if out.Scope != "shop" || out.Hash != hashOf([]byte(shopYAML)) || out.Version == 0 {
		t.Fatalf("%+v", out)
	}
	if f.read("projects.d/shop.yaml") != shopYAML {
		t.Fatal("not written")
	}
	if len(f.m.Current().Projects) != 1 {
		t.Fatal("not in force")
	}
	v, err := f.m.Version(ctx, out.Version)
	if err != nil || v.Actor != "ana" || v.Comment != "first" || v.Source != store.SourceAPI || v.Scope != "shop" {
		t.Fatalf("%+v %v", v, err)
	}
	view, err := f.m.Project("shop")
	if err != nil || view.Hash != out.Hash || view.Path != "projects.d/shop.yaml" || view.Content != shopYAML {
		t.Fatalf("%+v %v", view, err)
	}
	if _, err := f.m.Project("nope"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if ps, _ := f.m.Projects(); len(ps) != 1 {
		t.Fatalf("%+v", ps)
	}
	// The same text again changes nothing and records nothing.
	again, err := f.m.PutProject(ctx, "shop", []byte(shopYAML), Change{})
	if err != nil || again.Version != 0 || again.Hash != out.Hash {
		t.Fatalf("%+v %v", again, err)
	}
	if vs, _ := f.m.Versions(ctx, "shop", 10, 0); len(vs) != 1 {
		t.Fatalf("%+v", vs)
	}
}

func TestConflictDetection(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	base := hashOf([]byte(shopYAML))
	edited := strings.Replace(shopYAML, "nginx:1", "nginx:2", 1)
	if _, err := f.m.PutProject(ctx, "shop", []byte(edited), Change{BaseHash: base}); err != nil {
		t.Fatal(err)
	}
	// Someone else still holds the old hash.
	other := strings.Replace(shopYAML, "nginx:1", "nginx:3", 1)
	_, err := f.m.PutProject(ctx, "shop", []byte(other), Change{BaseHash: base})
	var ch *ChangedError
	if !errors.As(err, &ch) || ch.Hash != hashOf([]byte(edited)) {
		t.Fatalf("%v", err)
	}
	if f.read("projects.d/shop.yaml") != edited {
		t.Fatal("a refused change wrote")
	}
	_, err = f.m.PatchProject(ctx, "shop", []model.Op{{Op: model.OpSet, Path: []any{"services", "web", "image"}, Value: "x"}}, Change{BaseHash: base})
	if !errors.As(err, &ch) {
		t.Fatalf("patch: %v", err)
	}
	_, err = f.m.DeleteProject(ctx, "shop", Change{BaseHash: base})
	if !errors.As(err, &ch) {
		t.Fatalf("delete: %v", err)
	}
	// A new file has no hash: a base on a file that does not exist conflicts.
	if _, err := f.m.PutProject(ctx, "other", []byte(projectYAML("other", "o.example.com")), Change{BaseHash: base}); !errors.As(err, &ch) || ch.Hash != "" {
		t.Fatalf("new: %v", err)
	}
	// Force bypasses the base check.
	if _, err := f.m.PutProject(ctx, "shop", []byte(other), Change{BaseHash: base, Force: true}); err != nil {
		t.Fatal(err)
	}
}

func TestForceDoesNotBypassValidation(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	bad := strings.Replace(shopYAML, "kind: container", "kind: teapot", 1)
	_, err := f.m.PutProject(ctx, "shop", []byte(bad), Change{Force: true})
	invalidOf(t, err)
	if f.read("projects.d/shop.yaml") != shopYAML {
		t.Fatal("wrote an invalid file")
	}
}

func TestInvalidRefusedWithLines(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	bad := strings.Replace(shopYAML, "image: nginx:1", "imagee: nginx:1", 1)
	_, err := f.m.PutProject(ctx, "shop", []byte(bad), Change{})
	inv := invalidOf(t, err)
	found := false
	for _, i := range inv.Issues {
		if i.Severity == model.SeverityError && i.Line == 7 && i.File == "projects.d/shop.yaml" {
			found = true
		}
	}
	if !found {
		t.Fatalf("%+v", inv.Issues)
	}
	if _, err := f.m.PutProject(ctx, "shop", []byte(projectYAML("other", "x.example.com")), Change{}); !hasIssue(invalidOf(t, err).Issues, model.CodeRequired, "must define") {
		t.Fatalf("a file for another project: %v", err)
	}
	if _, err := f.m.PutProject(ctx, "Bad Name", []byte(shopYAML), Change{}); err == nil {
		t.Fatal("bad name accepted")
	}
	if vs, _ := f.m.Versions(ctx, "shop", 10, 0); len(vs) != 1 {
		t.Fatalf("a refused change was recorded: %+v", vs)
	}
}

func TestPatchKeepsComments(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	out, err := f.m.PatchProject(ctx, "shop", []model.Op{{Op: model.OpSet, Path: []any{"services", "web", "image"}, Value: "nginx:2"}}, Change{Actor: "ana"})
	if err != nil {
		t.Fatal(err)
	}
	got := f.read("projects.d/shop.yaml")
	for _, keep := range []string{"# the shop, as the team knows it", "# pinned on purpose", "image: nginx:2"} {
		if !strings.Contains(got, keep) {
			t.Fatalf("%q lost:\n%s", keep, got)
		}
	}
	if out.Hash != hashOf([]byte(got)) || out.Version == 0 {
		t.Fatalf("%+v", out)
	}
	web := imageOf(f.m.Current(), "shop", "web")
	if web != "nginx:2" {
		t.Fatalf("not in force: %q", web)
	}
	if _, err := f.m.PatchProject(ctx, "ghost", nil, Change{}); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestInvalidPatchLeavesEverythingUntouched(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	before := f.m.Current()
	_, err := f.m.PatchProject(ctx, "shop", []model.Op{{Op: model.OpSet, Path: []any{"services", "web", "kind"}, Value: "teapot"}}, Change{})
	invalidOf(t, err)
	_, err = f.m.PatchProject(ctx, "shop", []model.Op{{Op: model.OpDelete, Path: []any{"services", "nope", "image"}}}, Change{})
	inv := invalidOf(t, err)
	if inv.Issues[0].Path != "ops[0]" {
		t.Fatalf("%+v", inv.Issues)
	}
	if f.read("projects.d/shop.yaml") != shopYAML || f.m.Current() != before {
		t.Fatal("state changed")
	}
	if vs, _ := f.m.Versions(ctx, "shop", 10, 0); len(vs) != 1 {
		t.Fatalf("%+v", vs)
	}
}

func TestPatchServer(t *testing.T) {
	f := newFixture(t, serverYAML+"# the machine\n", map[string]string{"ops": projectYAML("ops", "ops.example.com")})
	if _, err := f.m.PatchServer(ctx, []model.Op{{Op: model.OpSet, Path: []any{"platform", "allow"}, Value: []any{"host_steps"}}}, Change{}); err != nil {
		t.Fatal(err)
	}
	got := f.read("server.yaml")
	if !strings.Contains(got, "# the machine") || !strings.Contains(got, "host_steps") {
		t.Fatalf("%s", got)
	}
	if vs, _ := f.m.Versions(ctx, "", 10, 0); len(vs) != 2 {
		t.Fatalf("%+v", vs)
	}
}

func TestApplierRollbackOnRefusal(t *testing.T) {
	var log []string
	refuse := errors.New("not now")
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML},
		&recorder{name: "a", log: &log}, &recorder{name: "b", log: &log}, &recorder{name: "c", log: &log, refuse: refuse})
	before := f.m.Current()
	edited := strings.Replace(shopYAML, "nginx:1", "nginx:2", 1)
	_, err := f.m.PutProject(ctx, "shop", []byte(edited), Change{})
	if !errors.Is(err, refuse) {
		t.Fatal(err)
	}
	if got := strings.Join(log, " "); got != "a:prepare b:prepare c:refused b:rollback a:rollback" {
		t.Fatal(got)
	}
	if f.read("projects.d/shop.yaml") != shopYAML || f.m.Current() != before {
		t.Fatal("a refused change was applied")
	}
	if vs, _ := f.m.Versions(ctx, "shop", 10, 0); len(vs) != 1 {
		t.Fatalf("%+v", vs)
	}
}

func TestApplierBusyIsTyped(t *testing.T) {
	var log []string
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML}, &recorder{name: "a", log: &log, refuse: &BusyError{Reason: "a deployment is running"}})
	_, err := f.m.PutProject(ctx, "shop", []byte(strings.Replace(shopYAML, "nginx:1", "nginx:2", 1)), Change{})
	var busy *BusyError
	if !errors.As(err, &busy) || busy.Reason != "a deployment is running" {
		t.Fatal(err)
	}
}

func TestApplierCommitOrderAndOldNew(t *testing.T) {
	var log []string
	var olds, nexts []*model.Config
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML}, &recorder{name: "a", log: &log}, &recorder{name: "b", log: &log}, spy{&olds, &nexts})
	before := f.m.Current()
	if _, err := f.m.PatchProject(ctx, "shop", []model.Op{{Op: model.OpSet, Path: []any{"services", "web", "image"}, Value: "nginx:2"}}, Change{}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(log, " "); got != "a:prepare b:prepare a:commit b:commit" {
		t.Fatal(got)
	}
	if olds[0] != before || nexts[0] != f.m.Current() || nexts[0] == before {
		t.Fatal("old and next are not the configuration in force before and after")
	}
}

type spy struct{ olds, nexts *[]*model.Config }

func (s spy) Prepare(old, next *model.Config) (Commit, error) {
	*s.olds, *s.nexts = append(*s.olds, old), append(*s.nexts, next)
	return nil, nil
}

func TestRestore(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	first, _ := f.m.Versions(ctx, "shop", 10, 0)
	edited := strings.Replace(shopYAML, "nginx:1", "nginx:2", 1)
	if _, err := f.m.PutProject(ctx, "shop", []byte(edited), Change{}); err != nil {
		t.Fatal(err)
	}
	out, err := f.m.Restore(ctx, first[0].ID, Change{Actor: "ana", BaseHash: hashOf([]byte(edited))})
	if err != nil {
		t.Fatal(err)
	}
	if f.read("projects.d/shop.yaml") != shopYAML || out.Version == 0 {
		t.Fatalf("%+v", out)
	}
	v, _ := f.m.Version(ctx, out.Version)
	if v.Source != store.SourceRestore || v.Actor != "ana" || !strings.Contains(v.Comment, fmt.Sprint(first[0].ID)) {
		t.Fatalf("%+v", v)
	}
	if imageOf(f.m.Current(), "shop", "web") != "nginx:1" {
		t.Fatal("not in force")
	}
	if _, err := f.m.Restore(ctx, 9999, Change{}); !errors.Is(err, store.ErrNotFound) {
		t.Fatal(err)
	}
}

func TestDeleteKeepsHistoryAndRestoreBringsItBack(t *testing.T) {
	var log []string
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML, "blog": projectYAML("blog", "b.example.com")}, &recorder{name: "a", log: &log})
	out, err := f.m.DeleteProject(ctx, "shop", Change{Actor: "ana"})
	if err != nil {
		t.Fatal(err)
	}
	if f.exists("projects.d/shop.yaml") || out.Hash != "" || out.Version == 0 {
		t.Fatalf("%+v", out)
	}
	if len(f.m.Current().Projects) != 1 {
		t.Fatalf("still in force: %+v", f.m.Current().Projects)
	}
	vs, _ := f.m.Versions(ctx, "shop", 10, 0)
	if len(vs) != 2 || vs[0].Hash != "" {
		t.Fatalf("%+v", vs)
	}
	if _, err := f.m.Project("shop"); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if _, err := f.m.DeleteProject(ctx, "shop", Change{}); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	// The history of a deleted project is still there, and an older version brings the file back.
	if _, err := f.m.Restore(ctx, vs[1].ID, Change{}); err != nil {
		t.Fatal(err)
	}
	if f.read("projects.d/shop.yaml") != shopYAML || len(f.m.Current().Projects) != 2 {
		t.Fatal("not restored")
	}
	// Restoring the deletion version deletes it again.
	vs, _ = f.m.Versions(ctx, "shop", 10, 0)
	var del int64
	for _, v := range vs {
		if v.Hash == "" {
			del = v.ID
		}
	}
	if _, err := f.m.Restore(ctx, del, Change{}); err != nil || f.exists("projects.d/shop.yaml") {
		t.Fatal(err)
	}
}

func TestCheckErrorsBlockChanges(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	before := f.m.Current()

	// host_steps needs the privilege from the server.
	_, err := f.m.PutProject(ctx, "ops", []byte(hostStepYAML), Change{})
	if !hasIssue(invalidOf(t, err).Issues, model.CodePrivilege, "host_steps") {
		t.Fatal(err)
	}
	// Two projects answering on one host.
	_, err = f.m.PutProject(ctx, "blog", []byte(projectYAML("blog", "shop.example.com")), Change{})
	if inv := invalidOf(t, err); !hasIssue(inv.Issues, model.CodeDuplicate, "") && !hasIssue(inv.Issues, model.CodeConflict, "") {
		t.Fatalf("%+v", inv.Issues)
	}
	if f.exists("projects.d/ops.yaml") || f.exists("projects.d/blog.yaml") || f.m.Current() != before {
		t.Fatal("a blocked change was applied")
	}
	// Withdrawing the privilege from the server is refused while a project needs it.
	g := newFixture(t, serverHostSteps, map[string]string{"ops": hostStepYAML})
	_, err = g.m.PutServer(ctx, []byte(serverYAML), Change{})
	if !hasIssue(invalidOf(t, err).Issues, model.CodePrivilege, "host_steps") {
		t.Fatal(err)
	}
	if _, err := g.m.PutProject(ctx, "ops", []byte(hostStepYAML), Change{}); err != nil {
		t.Fatal(err)
	}
}

func TestWarningsDoNotBlock(t *testing.T) {
	// A service that uses a connection this server does not have is blocked, not refused: a warning.
	f := newFixture(t, serverYAML, nil)
	doc := "schema: 2\nproject: shop\nservices:\n  web: {kind: container, image: nginx:1, uses: [{connection: variables/queue}]}\n"
	out, err := f.m.PutProject(ctx, "shop", []byte(doc), Change{})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Issues) == 0 || out.Issues.Errors() != 0 {
		t.Fatalf("%+v", out.Issues)
	}
	is, err := f.m.ValidateProject("shop", []byte(doc))
	if err != nil || len(is) == 0 || is.Errors() != 0 {
		t.Fatalf("%+v %v", is, err)
	}
}

func TestValidateWritesNothing(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	is, err := f.m.ValidateProject("shop", []byte("schema: 2\nproject: shop\nservices:\n  web: {kind: container, imagee: x}\n"))
	if err != nil || is.Errors() == 0 {
		t.Fatalf("%+v %v", is, err)
	}
	if is, _ := f.m.ValidateProject("blog", []byte(projectYAML("blog", "shop.example.com"))); is.Errors() == 0 {
		t.Fatal("duplicate host not reported")
	}
	if is, _ := f.m.ValidateServer([]byte("schema: 2\nkind: server\nserver: n\nplatform: {allow: [nope]}\n")); is.Errors() == 0 {
		t.Fatal("bad server accepted")
	}
	if f.exists("projects.d/blog.yaml") || f.read("projects.d/shop.yaml") != shopYAML {
		t.Fatal("validate wrote")
	}
	if ents, _ := os.ReadDir(filepath.Join(f.dir, "projects.d")); len(ents) != 1 {
		t.Fatalf("stray files: %v", ents)
	}
}

func TestConcurrentChangesSerialize(t *testing.T) {
	f := newFixture(t, serverYAML, nil)
	var wg sync.WaitGroup
	const n = 12
	errs := make([]error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			name := fmt.Sprintf("p%d", i)
			_, errs[i] = f.m.PutProject(ctx, name, []byte(projectYAML(name, name+".example.com")), Change{})
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	if got := len(f.m.Current().Projects); got != n {
		t.Fatalf("%d projects in force: a change was lost", got)
	}
	// Two writers on one file with the same base: exactly one wins.
	base := hashOf([]byte(projectYAML("p0", "p0.example.com")))
	var won, lost int
	var mu sync.Mutex
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			doc := strings.Replace(projectYAML("p0", "p0.example.com"), "nginx:1", fmt.Sprintf("nginx:%d", i+2), 1)
			_, err := f.m.PutProject(ctx, "p0", []byte(doc), Change{BaseHash: base})
			mu.Lock()
			defer mu.Unlock()
			var ch *ChangedError
			switch {
			case err == nil:
				won++
			case errors.As(err, &ch):
				lost++
			default:
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if won != 1 || lost != 7 {
		t.Fatalf("won %d lost %d", won, lost)
	}
}

func TestReloadAppliesHandEdits(t *testing.T) {
	var log []string
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML}, &recorder{name: "a", log: &log})
	if ok, err := f.m.Reload(ctx); ok || err != nil {
		t.Fatalf("nothing changed: %v %v", ok, err)
	}
	edited := strings.Replace(shopYAML, "nginx:1", "nginx:2", 1)
	write(t, filepath.Join(f.dir, "projects.d", "shop.yaml"), edited)
	write(t, filepath.Join(f.dir, "projects.d", "blog.yaml"), projectYAML("blog", "b.example.com"))
	ok, err := f.m.Reload(ctx)
	if !ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}
	if len(f.m.Current().Projects) != 2 || strings.Join(log, " ") != "a:prepare a:commit" {
		t.Fatalf("%d %v", len(f.m.Current().Projects), log)
	}
	for _, scope := range []string{"shop", "blog"} {
		vs, _ := f.m.Versions(ctx, scope, 10, 0)
		if vs[0].Source != store.SourceFile || vs[0].Actor != ActorFile {
			t.Fatalf("%s: %+v", scope, vs)
		}
	}
	if ok, _ := f.m.Reload(ctx); ok {
		t.Fatal("applied twice")
	}
	// A file removed by hand is recorded as deleted.
	if err := os.Remove(filepath.Join(f.dir, "projects.d", "blog.yaml")); err != nil {
		t.Fatal(err)
	}
	if ok, err := f.m.Reload(ctx); !ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}
	if vs, _ := f.m.Versions(ctx, "blog", 10, 0); vs[0].Hash != "" || len(f.m.Current().Projects) != 1 {
		t.Fatalf("%+v", vs)
	}
}

func TestReloadKeepsRunningConfigurationWhenInvalid(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	before := f.m.Current()
	write(t, filepath.Join(f.dir, "projects.d", "shop.yaml"), "schema: 2\nproject: shop\nservices: [\n")
	ok, err := f.m.Reload(ctx)
	invalidOf(t, err)
	if ok || f.m.Current() != before || f.m.Problem() == "" {
		t.Fatalf("%v %q", ok, f.m.Problem())
	}
	if vs, _ := f.m.Versions(ctx, "shop", 10, 0); len(vs) != 1 {
		t.Fatalf("%+v", vs)
	}
	// Fixed by hand: applied, and the problem is gone.
	write(t, filepath.Join(f.dir, "projects.d", "shop.yaml"), shopYAML+"# fixed\n")
	if ok, err := f.m.Reload(ctx); !ok || err != nil || f.m.Problem() != "" {
		t.Fatalf("%v %v %q", ok, err, f.m.Problem())
	}
}

func TestReloadWaitsWhenBusy(t *testing.T) {
	var log []string
	busy := &recorder{name: "a", log: &log, refuse: &BusyError{Reason: "deploying"}}
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML}, busy)
	before := f.m.Current()
	write(t, filepath.Join(f.dir, "projects.d", "shop.yaml"), strings.Replace(shopYAML, "nginx:1", "nginx:2", 1))
	_, err := f.m.Reload(ctx)
	var b *BusyError
	if !errors.As(err, &b) || f.m.Current() != before || f.m.Problem() != "" {
		t.Fatalf("%v", err)
	}
	busy.refuse = nil
	if ok, err := f.m.Reload(ctx); !ok || err != nil {
		t.Fatalf("%v %v", ok, err)
	}
}

func TestWatchStopsWithContext(t *testing.T) {
	f := newFixture(t, serverYAML, map[string]string{"shop": shopYAML})
	c, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { f.m.Watch(c, time.Millisecond); close(done) }()
	write(t, filepath.Join(f.dir, "projects.d", "blog.yaml"), projectYAML("blog", "b.example.com"))
	deadline := time.Now().Add(5 * time.Second)
	for len(f.m.Current().Projects) != 2 {
		if time.Now().After(deadline) {
			t.Fatal("not applied")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done
}

func imageOf(cfg *model.Config, project, service string) string {
	for _, p := range cfg.Projects {
		if p.Name == project {
			if c, ok := p.Services[service].Spec.(*model.Container); ok {
				return c.Image
			}
		}
	}
	return ""
}
