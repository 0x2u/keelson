package model

import (
	"fmt"
	"reflect"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// The walker checks a YAML tree against the Go types before anything is decoded, so that every problem carries the line
// of the key that caused it and one pass reports all of them: unknown keys, keys that are reserved for later, kinds
// and capabilities that do not exist or are planned.

var (
	durationType = reflect.TypeOf(Duration(0))
	sizeType     = reflect.TypeOf(Size(0))
	portSpecType = reflect.TypeOf(PortSpec{})
	stringList   = reflect.TypeOf(StringList(nil))
	imageRefType = reflect.TypeOf(ImageRef{})
	useEnvType   = reflect.TypeOf(UseEnv{})
	connDefType  = reflect.TypeOf(ConnectionDef{})
	nodeType     = reflect.TypeOf(yaml.Node{})
	serviceType  = reflect.TypeOf(Service{})
)

type fieldInfo struct {
	Key  string
	Type reflect.Type
	// Reserved is the capability this key is reserved for ("" when it is a live key).
	Reserved string
	// Owner and GoName say where the field is declared (an inline struct, for a flattened field): the generated schema
	// looks the field's documentation up by them.
	Owner  string
	GoName string
}

func indirect(t reflect.Type) reflect.Type {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	return t
}

// fieldsOf lists the keys of a struct type: the exported fields with a yaml name, inline structs flattened.
func fieldsOf(t reflect.Type) []fieldInfo {
	var out []fieldInfo
	for i := range t.NumField() {
		f := t.Field(i)
		if !f.IsExported() {
			continue
		}
		tag := f.Tag.Get("yaml")
		if tag == "-" {
			continue
		}
		name, opts, _ := strings.Cut(tag, ",")
		if strings.Contains(opts, "inline") {
			out = append(out, fieldsOf(indirect(f.Type))...)
			continue
		}
		if name == "" {
			name = strings.ToLower(f.Name)
		}
		out = append(out, fieldInfo{Key: name, Type: f.Type, Reserved: f.Tag.Get("reserved"), Owner: t.Name(), GoName: f.Name})
	}
	return out
}

// reservedCapability splits a `reserved` tag: "step.runs_on" is a field, "trigger:schedule" a capability of a family.
func reservedCapability(tag string) (Family, string) {
	if fam, name, ok := strings.Cut(tag, ":"); ok {
		return Family(fam), name
	}
	return FamField, tag
}

// opaque says the walker does not look inside a type: scalars and types that read themselves.
func opaque(t reflect.Type) bool {
	switch t {
	case durationType, sizeType, portSpecType, stringList, imageRefType, useEnvType, connDefType, nodeType:
		return true
	}
	return false
}

// walker collects the issues of one document.
type walker struct {
	root string
	out  []Issue
}

func (w *walker) add(code string, n *yaml.Node, path, format string, args ...any) {
	is := Issue{Severity: SeverityError, Path: joinPath(w.root, path), Code: code, Message: fmt.Sprintf(format, args...)}
	if n != nil {
		is.Line = n.Line
	}
	w.out = append(w.out, is)
}

func (w *walker) addIssue(is *Issue, n *yaml.Node, path string) {
	is.Path = joinPath(w.root, path)
	if n != nil {
		is.Line = n.Line
	}
	w.out = append(w.out, *is)
}

func joinPath(a, b string) string {
	switch {
	case a == "":
		return b
	case b == "":
		return a
	}
	return a + "." + b
}

// walk checks node n against type t.
func (w *walker) walk(n *yaml.Node, t reflect.Type, path string) {
	n = deref(n)
	if n == nil {
		return
	}
	t = indirect(t)
	if opaque(t) {
		return
	}
	if t == serviceType {
		w.service(n, path)
		return
	}
	switch t.Kind() {
	case reflect.Struct:
		w.structNode(n, t, path)
	case reflect.Slice:
		if n.Kind != yaml.SequenceNode {
			return
		}
		et := indirect(t.Elem())
		if et.Kind() != reflect.Struct && et.Kind() != reflect.Map && et.Kind() != reflect.Slice {
			return
		}
		for i, item := range n.Content {
			w.walk(item, t.Elem(), fmt.Sprintf("%s[%s]", path, itemLabel(item, i)))
		}
	case reflect.Map:
		if n.Kind != yaml.MappingNode {
			return
		}
		et := indirect(t.Elem())
		if et.Kind() != reflect.Struct {
			return
		}
		for i := 0; i+1 < len(n.Content); i += 2 {
			w.walk(n.Content[i+1], t.Elem(), joinPath(path, n.Content[i].Value))
		}
	}
}

func (w *walker) structNode(n *yaml.Node, t reflect.Type, path string) {
	if n.Kind != yaml.MappingNode {
		return
	}
	known := map[string]fieldInfo{}
	for _, f := range fieldsOf(t) {
		known[f.Key] = f
	}
	for i := 0; i+1 < len(n.Content); i += 2 {
		k, v := n.Content[i], n.Content[i+1]
		if k.Tag == "!!merge" || k.Value == "<<" {
			continue
		}
		f, ok := known[k.Value]
		switch {
		case !ok:
			where := "the document"
			if path != "" {
				where = path
			}
			w.add(CodeUnknownKey, k, joinPath(path, k.Value), "unknown key %q in %s", k.Value, where)
		case f.Reserved != "":
			fam, name := reservedCapability(f.Reserved)
			if is := check(fam, name); is != nil {
				w.addIssue(is, k, joinPath(path, k.Value))
			}
		default:
			w.walk(v, f.Type, joinPath(path, k.Value))
		}
	}
}

// service walks a service by its kind.
func (w *walker) service(n *yaml.Node, path string) {
	if n.Kind != yaml.MappingNode {
		w.add(CodeBadValue, n, path, "a service is a mapping with a kind")
		return
	}
	kindNode := value(n, "kind")
	kind := text(n, "kind")
	if kind == "" {
		w.add(CodeRequired, n, path, "a service needs a kind (%s)", strings.Join(implementedNames(FamKind), ", "))
		return
	}
	spec := newSpec(kind)
	if spec == nil {
		if is := check(FamKind, kind); is != nil {
			w.addIssue(is, kindNode, joinPath(path, "kind"))
		}
		return
	}
	w.structNode(n, reflect.TypeOf(spec).Elem(), path)
}

func itemLabel(item *yaml.Node, i int) string {
	if item = deref(item); item != nil && item.Kind == yaml.MappingNode {
		for _, key := range []string{"name", "host", "path", "target"} {
			if v := text(item, key); v != "" {
				return v
			}
		}
	}
	return fmt.Sprint(i)
}

func implementedNames(f Family) []string {
	var out []string
	for _, n := range Known(f) {
		if registry[f][n].State == Implemented {
			out = append(out, n)
		}
	}
	return out
}

// KnownKeys lists the keys a section of a project file accepts, sorted: the top level for "", else a dotted path such
// as "services.container.run". Services are addressed by their kind: "services.container" stands for any service of
// that kind. It is what a form, a completion or a test of the schema asks.
func KnownKeys(path string) []string {
	t := reflect.TypeOf(Project{})
	if path != "" {
		for _, seg := range strings.Split(path, ".") {
			t = indirect(t)
			for t.Kind() == reflect.Slice || t.Kind() == reflect.Map {
				t = indirect(t.Elem())
			}
			if t == serviceType {
				spec := newSpec(seg)
				if spec == nil {
					return nil
				}
				t = reflect.TypeOf(spec).Elem()
				continue
			}
			var next reflect.Type
			for _, f := range fieldsOf(t) {
				if f.Key == seg {
					next = f.Type
				}
			}
			if next == nil {
				return nil
			}
			t = next
		}
	}
	t = indirect(t)
	for t.Kind() == reflect.Slice || t.Kind() == reflect.Map {
		t = indirect(t.Elem())
	}
	if t.Kind() != reflect.Struct {
		return nil
	}
	var keys []string
	for _, f := range fieldsOf(t) {
		keys = append(keys, f.Key)
	}
	sort.Strings(keys)
	return keys
}
