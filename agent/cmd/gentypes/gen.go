package main

import (
	"encoding/json"
	"fmt"
	"path"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"time"
)

// modulePath is the import path prefix of the packages whose types are generated; their sources are read for comments.
const modulePath = "github.com/0x2u/keelson/agent/"

// renames gives a Go type a TypeScript name other than its own, where two packages use the same one. The key is the
// package's last path element, a dot and the type's name.
var renames = map[string]string{
	"model.Scope":    "ConnectionScope",
	"model.State":    "CapabilityState",
	"model.Family":   "CapabilityFamily",
	"store.Scope":    "DeliveryScope",
	"sysinfo.Host":   "HostInfo",
	"sysinfo.Load":   "HostLoad",
	"sysinfo.Memory": "HostMemory",
	"sysinfo.Disk":   "HostDisk",
}

// fieldTypes overrides the TypeScript type of a field the reflection cannot say: the key is "pkg.Type.Field".
var fieldTypes = map[string]string{
	"model.Op.Path": "(string | number)[]",
}

var (
	timeType = reflect.TypeFor[time.Time]()
	rawType  = reflect.TypeFor[json.RawMessage]()
)

var identifier = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]*$`)

// gen turns Go types into TypeScript declarations. It reaches every type a root mentions, once, and keeps the text of
// each declaration under its TypeScript name.
type gen struct {
	root string
	// param is the type that stands for the type parameter in the templates of the generic types.
	param     reflect.Type
	templates map[string]reflect.Type

	docs  map[string]*pkgDocs
	names map[reflect.Type]string
	owner map[string]reflect.Type
	decls map[string]string
	// qual is put before the name of a type when an expression is written: "" in the declarations, "T." in a file that
	// imports them as T.
	qual string
}

// newGen makes a generator that reads sources under root (the agent's directory). templates are instances of the generic
// types written with param for the type parameter; they say how a generic type is declared.
func newGen(root string, param reflect.Type, templates ...reflect.Type) *gen {
	g := &gen{
		root: root, param: param, templates: map[string]reflect.Type{},
		docs: map[string]*pkgDocs{}, names: map[reflect.Type]string{}, owner: map[string]reflect.Type{}, decls: map[string]string{},
	}
	for _, t := range templates {
		g.templates[t.PkgPath()+"."+baseName(t)] = t
	}
	return g
}

func baseName(t reflect.Type) string {
	n := t.Name()
	if i := strings.IndexByte(n, '['); i >= 0 {
		return n[:i]
	}
	return n
}

func (g *gen) pkgDocs(t reflect.Type) (*pkgDocs, error) {
	p := t.PkgPath()
	if d, ok := g.docs[p]; ok {
		return d, nil
	}
	dir := path.Join(g.root, strings.TrimPrefix(p, modulePath))
	d, err := readPackage(dir)
	if err != nil {
		return nil, fmt.Errorf("read the sources of %s: %w", p, err)
	}
	g.docs[p] = d
	return d, nil
}

func ours(t reflect.Type) bool { return strings.HasPrefix(t.PkgPath(), modulePath) }

// tsName is the name a named type is declared under.
func tsName(t reflect.Type) string {
	short := path.Base(t.PkgPath()) + "." + baseName(t)
	if n, ok := renames[short]; ok {
		return n
	}
	return baseName(t)
}

// expr is the TypeScript type of t. A named type it reaches is declared as a side effect.
func (g *gen) expr(t reflect.Type) (string, error) {
	switch t {
	case timeType:
		return "string", nil
	case rawType:
		return "unknown", nil
	case g.param:
		return "T", nil
	}
	switch t.Kind() {
	case reflect.Ptr:
		return g.expr(t.Elem())
	case reflect.Bool:
		return "boolean", nil
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Float32, reflect.Float64:
		if t.Name() != "" && t.PkgPath() != "" {
			if !ours(t) {
				return "", fmt.Errorf("the type %s has no TypeScript form: write the number of seconds or bytes instead", t)
			}
			return g.named(t)
		}
		return "number", nil
	case reflect.String:
		if t.PkgPath() != "" {
			if !ours(t) {
				return "", fmt.Errorf("the type %s has no TypeScript form", t)
			}
			return g.named(t)
		}
		return "string", nil
	case reflect.Slice, reflect.Array:
		if t.Elem().Kind() == reflect.Uint8 {
			return "string", nil
		}
		e, err := g.expr(t.Elem())
		if err != nil {
			return "", err
		}
		if strings.Contains(e, " | ") {
			e = "(" + e + ")"
		}
		return e + "[]", nil
	case reflect.Map:
		if t.Key().Kind() != reflect.String {
			return "", fmt.Errorf("the map type %s has no string keys", t)
		}
		v, err := g.expr(t.Elem())
		if err != nil {
			return "", err
		}
		return "Record<string, " + v + ">", nil
	case reflect.Interface:
		return "unknown", nil
	case reflect.Struct:
		if t.Name() == "" {
			return "", fmt.Errorf("an anonymous struct has no name: give it a type")
		}
		if !ours(t) {
			return "", fmt.Errorf("the type %s has no TypeScript form", t)
		}
		return g.named(t)
	}
	return "", fmt.Errorf("the type %s has no TypeScript form", t)
}

// named declares a named type of the module, and returns the expression that refers to it.
func (g *gen) named(t reflect.Type) (string, error) {
	if strings.Contains(t.Name(), "[") {
		return g.instance(t)
	}
	name := tsName(t)
	if err := g.declare(t, name, nil); err != nil {
		return "", err
	}
	return g.qual + name, nil
}

// instance refers to an instance of a generic type: Page[Item] is Page<Item>, the type argument being found by laying the
// template over the instance.
func (g *gen) instance(t reflect.Type) (string, error) {
	tmpl, ok := g.templates[t.PkgPath()+"."+baseName(t)]
	if !ok {
		return "", fmt.Errorf("the generic type %s has no template", t)
	}
	arg, ok := bind(g.param, tmpl, t)
	if !ok {
		return "", fmt.Errorf("the type argument of %s cannot be found", t)
	}
	a, err := g.expr(arg)
	if err != nil {
		return "", err
	}
	name := tsName(tmpl)
	if err := g.declare(tmpl, name, []string{"T"}); err != nil {
		return "", err
	}
	return g.qual + name + "<" + a + ">", nil
}

// bind finds the type that stands where param does in the template, by walking the template and the instance together.
func bind(param, tmpl, inst reflect.Type) (reflect.Type, bool) {
	if tmpl == param {
		return inst, true
	}
	if tmpl.Kind() != inst.Kind() {
		return nil, false
	}
	switch tmpl.Kind() {
	case reflect.Ptr, reflect.Slice, reflect.Array, reflect.Map:
		return bind(param, tmpl.Elem(), inst.Elem())
	case reflect.Struct:
		for i := range tmpl.NumField() {
			if t, ok := bind(param, tmpl.Field(i).Type, inst.Field(i).Type); ok {
				return t, true
			}
		}
	}
	return nil, false
}

// declare writes the declaration of a named type once under name. Two Go types that want the same name are an error.
func (g *gen) declare(t reflect.Type, name string, params []string) error {
	if other, ok := g.owner[name]; ok {
		if other == t {
			return nil
		}
		return fmt.Errorf("the types %s and %s are both named %s in TypeScript: add one to renames", other, t, name)
	}
	g.owner[name] = t
	g.names[t] = name

	saved := g.qual
	g.qual = ""
	defer func() { g.qual = saved }()

	docs, err := g.pkgDocs(t)
	if err != nil {
		return err
	}
	doc := docs.types[baseName(t)]
	var text string
	switch t.Kind() {
	case reflect.Struct:
		text, err = g.structDecl(t, name, params, doc, docs)
	default:
		text = aliasDecl(t, name, doc, docs)
	}
	if err != nil {
		return err
	}
	g.decls[name] = text
	return nil
}

// aliasDecl declares a named basic type: the union of its constants when it has some, its base type otherwise.
func aliasDecl(t reflect.Type, name, doc string, docs *pkgDocs) string {
	var b strings.Builder
	b.WriteString(jsdoc("", doc))
	consts := docs.consts[baseName(t)]
	if len(consts) == 0 || t.Kind() != reflect.String {
		base := "string"
		if t.Kind() != reflect.String {
			base = "number"
		}
		fmt.Fprintf(&b, "export type %s = %s;\n", name, base)
		return b.String()
	}
	fmt.Fprintf(&b, "export type %s =\n", name)
	for _, c := range consts {
		b.WriteString(jsdoc("  ", c.doc))
		fmt.Fprintf(&b, "  | %s\n", quote(c.value))
	}
	out := strings.TrimRight(b.String(), "\n")
	return out + ";\n"
}

func (g *gen) structDecl(t reflect.Type, name string, params []string, doc string, docs *pkgDocs) (string, error) {
	short := path.Base(t.PkgPath()) + "." + baseName(t)
	var extends []string
	var body strings.Builder
	for i := range t.NumField() {
		f := t.Field(i)
		tag, hasTag := f.Tag.Lookup("json")
		if tag == "-" {
			continue
		}
		jname, opts, _ := strings.Cut(tag, ",")
		if f.Anonymous && jname == "" {
			if f.Type.Kind() != reflect.Struct {
				return "", fmt.Errorf("%s: the embedded field %s is not a struct", t, f.Name)
			}
			e, err := g.expr(f.Type)
			if err != nil {
				return "", fmt.Errorf("%s.%s: %w", t, f.Name, err)
			}
			extends = append(extends, e)
			continue
		}
		if !f.IsExported() {
			continue
		}
		if !hasTag || jname == "" {
			return "", fmt.Errorf("%s.%s has no json tag", t, f.Name)
		}
		optional := strings.Contains(","+opts+",", ",omitempty,") || strings.Contains(","+opts+",", ",omitzero,")
		typ, ok := fieldTypes[short+"."+f.Name]
		if !ok {
			var err error
			if typ, err = g.expr(f.Type); err != nil {
				return "", fmt.Errorf("%s.%s: %w", t, f.Name, err)
			}
			if f.Type.Kind() == reflect.Ptr && !optional {
				typ += " | null"
			}
		}
		body.WriteString(jsdoc("  ", docs.fields[baseName(t)][f.Name]))
		mark := ""
		if optional {
			mark = "?"
		}
		fmt.Fprintf(&body, "  %s%s: %s;\n", propName(jname), mark, typ)
	}
	var b strings.Builder
	b.WriteString(jsdoc("", doc))
	fmt.Fprintf(&b, "export interface %s", name)
	if len(params) > 0 {
		b.WriteString("<" + strings.Join(params, ", ") + ">")
	}
	if len(extends) > 0 {
		b.WriteString(" extends " + strings.Join(extends, ", "))
	}
	if body.Len() == 0 {
		b.WriteString(" {}\n")
		return b.String(), nil
	}
	b.WriteString(" {\n" + body.String() + "}\n")
	return b.String(), nil
}

func propName(s string) string {
	if identifier.MatchString(s) {
		return s
	}
	return quote(s)
}

func quote(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

// jsdoc writes a comment of one line when it fits and of several otherwise; nothing for an empty one.
func jsdoc(indent, text string) string {
	if text == "" {
		return ""
	}
	text = strings.ReplaceAll(text, "*/", "*\\/")
	if !strings.Contains(text, "\n") {
		return indent + "/** " + text + " */\n"
	}
	var b strings.Builder
	b.WriteString(indent + "/**\n")
	for _, line := range strings.Split(text, "\n") {
		if line == "" {
			b.WriteString(indent + " *\n")
			continue
		}
		b.WriteString(indent + " * " + line + "\n")
	}
	b.WriteString(indent + " */\n")
	return b.String()
}

// declarations is every declaration made so far, sorted by name.
func (g *gen) declarations() string {
	names := make([]string, 0, len(g.decls))
	for n := range g.decls {
		names = append(names, n)
	}
	sort.Strings(names)
	parts := make([]string, len(names))
	for i, n := range names {
		parts[i] = g.decls[n]
	}
	return strings.Join(parts, "\n")
}
