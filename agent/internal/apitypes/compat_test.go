package apitypes

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
)

// shape describes the API one line per fact: each endpoint with its credential, each field a client may read of an answer
// ("<") and each one it may send (">", with "?" when it can be left out). The path of a field is where it is in the JSON, so
// renaming a Go type changes nothing.
func shape() []string {
	var out []string
	for _, e := range Endpoints {
		out = append(out, fmt.Sprintf("%s [%s]", e.Key(), e.Auth))
		out = append(out, fields(e.Key()+" <", e.Response, false, nil)...)
		out = append(out, fields(e.Key()+" > query", e.Query, true, nil)...)
		out = append(out, fields(e.Key()+" > body", e.Request, false, nil)...)
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func fields(at string, t reflect.Type, optional bool, inside []reflect.Type) []string {
	if t == nil {
		return nil
	}
	for {
		switch {
		case t.Kind() == reflect.Pointer:
			t = t.Elem()
			continue
		case t.Kind() == reflect.Slice && t.Elem().Kind() != reflect.Uint8:
			at, t = at+"[]", t.Elem()
			continue
		case t.Kind() == reflect.Map:
			at, t = at+"{}", t.Elem()
			continue
		}
		break
	}
	mark := ""
	if optional {
		mark = "?"
	}
	if t.Kind() != reflect.Struct || t.PkgPath() == "time" {
		return []string{at + mark + " " + jsonKind(t)}
	}
	if slices.Contains(inside, t) {
		return nil // a type that holds itself: its fields are listed where it was entered
	}
	inside = append(slices.Clone(inside), t)
	var out []string
	if !strings.HasSuffix(at, " body") && !strings.HasSuffix(at, " query") && !strings.HasSuffix(at, " <") {
		out = append(out, at+mark+" object")
	}
	for i := range t.NumField() {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		name, _ := jsonName(f)
		if f.Anonymous && name == "" {
			out = append(out, fields(at, f.Type, optional, inside)...)
			continue
		}
		tag := f.Tag.Get("json")
		can := optional || f.Type.Kind() == reflect.Pointer || strings.Contains(tag, ",omitempty") || strings.Contains(tag, ",omitzero")
		sep := "."
		if strings.HasSuffix(at, " <") || strings.HasSuffix(at, " body") || strings.HasSuffix(at, " query") {
			sep = " "
		}
		out = append(out, fields(at+sep+name, f.Type, can, inside)...)
	}
	return out
}

func jsonKind(t reflect.Type) string {
	switch t.Kind() {
	case reflect.Bool:
		return "bool"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Float32, reflect.Float64:
		return "number"
	case reflect.String:
		return "string"
	}
	if t.PkgPath() == "time" {
		return "string"
	}
	return "any"
}

// The promise of docs/stability.md: what a client of a released version calls, sends and reads works with every later one of
// the same major version. testdata/api-*.txt is the shape of the API at a release, never edited afterwards. When this fails,
// it is the change that is wrong, not the file.
//
// KEELSON_FREEZE_API=v1.0 go test ./internal/apitypes -run TestTheAPIOfPastReleasesStillWorks writes the file of a release.
func TestTheAPIOfPastReleasesStillWorks(t *testing.T) {
	now := shape()
	if release := os.Getenv("KEELSON_FREEZE_API"); release != "" {
		if err := os.WriteFile(filepath.Join("testdata", "api-"+release+".txt"), []byte(strings.Join(now, "\n")+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	files, err := filepath.Glob("testdata/api-*.txt")
	if err != nil || len(files) == 0 {
		t.Fatalf("no frozen API (%v)", err)
	}
	for _, file := range files {
		b, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		for _, problem := range broken(strings.Split(strings.TrimSpace(string(b)), "\n"), now) {
			t.Errorf("%s: %s", filepath.Base(file), problem)
		}
	}
}

// broken compares the shape of a release with the one of now: nothing it had may be gone or have another type, and a request
// that existed may not need more than it did. A request may need less, and an answer may always have what it sometimes had.
func broken(then, now []string) []string {
	have := map[string]bool{}
	for _, l := range now {
		have[l] = true
	}
	had := map[string]bool{}
	requests := map[string]bool{}
	var out []string
	for _, l := range then {
		had[l] = true
		if key, _, ok := strings.Cut(l, " > "); ok {
			requests[key] = true
		}
		switch {
		case have[l]:
		case strings.Contains(l, " > ") && have[relaxed(l)]: // a request may need less
		case strings.Contains(l, " < ") && have[strings.Replace(l, "? ", " ", 1)]: // an answer may always have it
		default:
			out = append(out, "gone or changed: "+l)
		}
	}
	for _, l := range now {
		key, field, ok := strings.Cut(l, " > ")
		if !ok || !requests[key] || had[l] || strings.Contains(field, "?") {
			continue
		}
		// A new object that is optional may well need its own fields.
		if parent, ok := newParent(l, had, now); ok && parent {
			continue
		}
		out = append(out, "a request needs more: "+l)
	}
	return out
}

// relaxed is the line of a field once it is optional: "x.y string" -> "x.y? string".
func relaxed(l string) string {
	i := strings.LastIndex(l, " ")
	return l[:i] + "?" + l[i:]
}

// newParent says a field is inside an optional object or list that the release did not have.
func newParent(l string, had map[string]bool, now []string) (bool, bool) {
	path := l[:strings.LastIndex(l, " ")]
	for {
		i := strings.LastIndex(path, ".")
		if i < 0 {
			return false, false
		}
		path = path[:i]
		line := path + "? object"
		if slices.Contains(now, line) && !had[line] && !had[path+" object"] {
			return true, true
		}
	}
}

func TestBrokenSaysWhatBreaksAClient(t *testing.T) {
	then := []string{"GET /a [read]", "GET /a < name string", "POST /b > body x string", "POST /b > body y? number"}
	for name, c := range map[string]struct {
		now  []string
		want int
	}{
		"the same":                            {then, 0},
		"a new endpoint, answer and option":   {append(slices.Clone(then), "GET /c [read]", "GET /a < more string", "POST /b > body z? string", "POST /c > body k string"), 0},
		"a field of an answer is gone":        {slices.Delete(slices.Clone(then), 1, 2), 1},
		"a field changes type":                {[]string{then[0], "GET /a < name number", then[2], then[3]}, 1},
		"another credential":                  {[]string{"GET /a [signed]", then[1], then[2], then[3]}, 1},
		"a new field is needed":               {append(slices.Clone(then), "POST /b > body z string"), 1},
		"an optional one is needed now":       {[]string{then[0], then[1], then[2], "POST /b > body y number"}, 2},
		"a needed one is optional now":        {[]string{then[0], then[1], "POST /b > body x? string", then[3]}, 0},
		"an answer may leave a field out now": {[]string{then[0], "GET /a < name? string", then[2], then[3]}, 1},
		"a new optional object with its own":  {append(slices.Clone(then), "POST /b > body o? object", "POST /b > body o.k string"), 0},
		"a needed field in an object it knew": {append(slices.Clone(then), "POST /b > body o object", "POST /b > body o.k string"), 2},
	} {
		if got := broken(then, c.now); len(got) != c.want {
			t.Errorf("%s: %d problems, want %d: %v", name, len(got), c.want, got)
		}
	}
}
