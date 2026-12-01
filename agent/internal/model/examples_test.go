package model

import (
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

const examplesDir = "../../../docs/examples"

func readExample(t *testing.T, rel string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(examplesDir, rel))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func glob(t *testing.T, pattern string) []string {
	t.Helper()
	files, err := filepath.Glob(filepath.Join(examplesDir, pattern))
	if err != nil || len(files) == 0 {
		t.Fatalf("no example matches %s (%v)", pattern, err)
	}
	sort.Strings(files)
	return files
}

func errorsOf(is Issues) Issues {
	var out Issues
	for _, i := range is {
		if i.Severity == SeverityError {
			out = append(out, i)
		}
	}
	return out
}

func TestServerExampleLoads(t *testing.T) {
	s, is := ParseServer(readExample(t, "server.yaml"), "server.yaml")
	if len(is) > 0 || s == nil {
		t.Fatalf("server.yaml: %v", is)
	}
	if s.Name != "node-a" || len(s.Connections) == 0 {
		t.Fatalf("unexpected server: %+v", s)
	}
}

func TestProjectExamplesLoad(t *testing.T) {
	kinds := map[string]bool{}
	for _, f := range glob(t, "projects/*.yaml") {
		ps, is := ParseProjects(readExample(t, "projects/"+filepath.Base(f)), f)
		if errs := errorsOf(is); len(errs) > 0 {
			t.Errorf("%s: %v", filepath.Base(f), errs)
			continue
		}
		for _, p := range ps {
			for _, s := range p.Services {
				kinds[s.Kind] = true
			}
		}
	}
	for _, c := range Capabilities() {
		if c.Family == FamKind && c.State == Implemented && !kinds[c.Name] {
			t.Errorf("no project example has a %s service", c.Name)
		}
	}
}

// The examples form one consistent server: the whole directory loads, and the cross-document checks find nothing to say.
func TestExamplesFormAConsistentConfig(t *testing.T) {
	dir := t.TempDir()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(dir, ServerFileName), readExample(t, "server.yaml"), 0o644))
	must(os.Mkdir(filepath.Join(dir, ProjectsDirName), 0o755))
	for _, f := range glob(t, "projects/*.yaml") {
		must(os.WriteFile(filepath.Join(dir, ProjectsDirName, filepath.Base(f)), readExample(t, "projects/"+filepath.Base(f)), 0o644))
	}
	cfg, is := LoadDir(dir)
	if cfg == nil {
		t.Fatalf("LoadDir: %v", is)
	}
	if len(cfg.Projects) < 10 {
		t.Fatalf("expected the examples' projects, got %d", len(cfg.Projects))
	}
	if issues := cfg.Check(); len(issues) > 0 {
		t.Fatalf("Check: %v", issues)
	}
}

// Every reserved example is refused, and only because of reserved or unknown capabilities: nothing else is wrong in it.
func TestReservedExamplesAreRefused(t *testing.T) {
	for _, f := range glob(t, "reserved/*.yaml") {
		name := filepath.Base(f)
		data := readExample(t, "reserved/"+name)
		first, _, _ := strings.Cut(string(data), "\n")
		if !strings.HasPrefix(first, "# EXPECTED: refused at load") {
			t.Fatalf("%s: the first line must say what is expected", name)
		}
		ps, is := ParseProjects(data, f)
		if ps != nil || len(is) == 0 {
			t.Errorf("%s: should be refused, got %d projects", name, len(ps))
			continue
		}
		for _, i := range is {
			if i.Code != CodeReserved {
				t.Errorf("%s: %s: expected only reserved issues, got %s: %s", name, i.Path, i.Code, i.Message)
			}
			if i.Line == 0 {
				t.Errorf("%s: %s: no line", name, i.Path)
			}
		}
	}
}

// Every `reserved` tag of the types names an entry of the registry, and every reserved field or trigger or probe of the
// registry that is not a plain value has such a tag.
func TestReservedTagsMatchTheRegistry(t *testing.T) {
	tagged := map[string]bool{}
	seen := map[reflect.Type]bool{}
	var scan func(reflect.Type)
	scan = func(tp reflect.Type) {
		tp = indirect(tp)
		for tp.Kind() == reflect.Slice || tp.Kind() == reflect.Map {
			tp = indirect(tp.Elem())
		}
		if tp.Kind() != reflect.Struct || seen[tp] || opaque(tp) {
			return
		}
		seen[tp] = true
		for i := range tp.NumField() {
			f := tp.Field(i)
			if !f.IsExported() {
				continue
			}
			if tag := f.Tag.Get("reserved"); tag != "" {
				fam, name := reservedCapability(tag)
				c, ok := Lookup(fam, name)
				switch {
				case !ok:
					t.Errorf("%s.%s: reserved:%q is not in the registry", tp.Name(), f.Name, tag)
				case c.State != Reserved:
					t.Errorf("%s.%s: reserved:%q is implemented in the registry", tp.Name(), f.Name, tag)
				}
				tagged[string(fam)+":"+name] = true
				continue
			}
			scan(f.Type)
		}
	}
	scan(reflect.TypeOf(Project{}))
	scan(reflect.TypeOf(Server{}))
	for _, k := range []string{"container", "static", "files", "job", "database"} {
		scan(reflect.TypeOf(newSpec(k)))
	}
	for _, c := range Capabilities() {
		if c.State == Reserved && (c.Family == FamField || c.Family == FamTrigger) && !tagged[string(c.Family)+":"+c.Name] {
			t.Errorf("reserved %s %q has no field tagged with it", c.Family, c.Name)
		}
	}
}

// Every reserved capability that is a value is refused with the reserved message, whichever place it is written.
func TestReservedValuesAreRefused(t *testing.T) {
	base := func(service string) string {
		return "schema: 2\nproject: t\nservices:\n  s:\n" + service + "\n"
	}
	templates := map[Family]func(name string) string{
		FamKind:     func(n string) string { return base("    kind: " + n) },
		FamProbe:    nil, // heartbeat is a tagged key, covered by TestReservedExamplesAreRefused
		FamPublish:  func(n string) string { return base("    kind: files\n    publish: [{target: " + n + "}]") },
		FamProvider: func(n string) string { return "schema: 2\nproject: t\nsource: {provider: " + n + ", repo: a/b}\n" },
		FamEngine:   func(n string) string { return base("    kind: database\n    engine: " + n) },
	}
	for _, c := range Capabilities() {
		tpl := templates[c.Family]
		if c.State != Reserved || tpl == nil {
			continue
		}
		ps, is := ParseProjects([]byte(tpl(c.Name)), "t.yaml")
		if ps != nil {
			t.Errorf("%s %s: accepted", c.Family, c.Name)
			continue
		}
		found := false
		for _, i := range is {
			if i.Code == CodeReserved && strings.Contains(i.Message, c.Name) {
				found = true
			}
		}
		if !found {
			t.Errorf("%s %s: refused, but not as reserved: %v", c.Family, c.Name, is)
		}
	}
}

func TestImplementedValuesAreAccepted(t *testing.T) {
	// Capabilities with a value form: each implemented one must be accepted by the loader.
	for _, p := range []string{"local"} {
		src := "schema: 2\nproject: t\nservices:\n  s:\n    kind: files\n    publish: [{target: " + p + ", from: [\"dist/*\"]}]\n"
		if _, is := ParseProjects([]byte(src), "t.yaml"); len(errorsOf(is)) > 0 {
			t.Errorf("publish target %s: %v", p, is)
		}
	}
}
