package model

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"
)

// The JSON Schema of the files is made from the structs, as the check of unknown keys is: one source, so the schema an
// editor uses cannot drift from what the loader accepts. It describes structure and types, not the rules that need the
// whole file or a server (references between services, unique hosts, the connections a server has): the loader and
// `keelson-agent config validate` are the check, the schema is for the editor. Keys reserved for later are in it, marked
// deprecated and refused, so that an editor says "planned" instead of "unknown".

// Schema files.
const (
	SchemaProject = "project" // a file of projects.d/
	SchemaServer  = "server"  // server.yaml
)

// SchemaDocs returns the documentation of a struct (field empty) or of one of its fields, by Go names; "" when there is none.
type SchemaDocs func(typeName, field string) string

// Schema returns the JSON Schema (draft 2020-12) of a project file or of a server file, indented, with the same bytes for
// the same structs and documentation.
func Schema(file string, docs SchemaDocs) ([]byte, error) {
	var root reflect.Type
	var title string
	switch file {
	case SchemaProject:
		root, title = reflect.TypeOf(Project{}), "Keelson project file (projects.d/NAME.yaml)"
	case SchemaServer:
		root, title = reflect.TypeOf(Server{}), "Keelson server file (server.yaml)"
	default:
		return nil, fmt.Errorf("unknown schema %q", file)
	}
	if docs == nil {
		docs = func(string, string) string { return "" }
	}
	g := &schemaGen{docs: docs, defs: map[string]any{}}
	top := g.object(root, true)
	props := top["properties"].(map[string]any)
	props["schema"] = map[string]any{"const": SchemaVersion, "description": "The version of the file format. Always 2."}
	top["required"] = []string{"schema"}
	if file == SchemaProject {
		top["required"] = []string{"schema", "project"}
	}
	top["$schema"] = "https://json-schema.org/draft/2020-12/schema"
	top["title"] = title
	for name, def := range g.units() {
		g.defs[name] = def
	}
	top["$defs"] = g.defs
	b, err := json.MarshalIndent(top, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

type schemaGen struct {
	docs SchemaDocs
	defs map[string]any
}

func (g *schemaGen) units() map[string]any {
	str := func(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }
	return map[string]any{
		"duration": map[string]any{
			"description": "A length of time as a string with a unit: 90s, 5m, 1h30m, 7d. A bare number is refused, but for 0.",
			"anyOf": []any{
				map[string]any{"type": "string", "pattern": DurationPattern},
				map[string]any{"const": 0},
			},
		},
		"size": map[string]any{
			"description": "An amount of bytes: 512m, 2g, 1GiB, or a number of bytes.",
			"anyOf": []any{
				map[string]any{"type": "string", "pattern": SizePattern},
				map[string]any{"type": "integer", "minimum": 0},
			},
		},
		"port": map[string]any{
			"description": "The container port the proxy forwards to, or {host: [3000, 3001], env: PORT} for a service on the host network that alternates between two host ports and is told which one to listen on through the variable env.",
			"anyOf": []any{
				map[string]any{"type": "integer", "minimum": 1, "maximum": 65535},
				map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"container": map[string]any{"type": "integer", "minimum": 1, "maximum": 65535},
						"host":      map[string]any{"type": "array", "items": map[string]any{"type": "integer", "minimum": 1, "maximum": 65535}},
						"env":       map[string]any{"type": "string", "pattern": EnvNamePattern},
					},
				},
			},
		},
		"stringList": map[string]any{
			"description": "One name, or a list of names.",
			"anyOf": []any{
				map[string]any{"type": "string"},
				map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
			},
		},
		"imageRef": map[string]any{
			"description": "An image name with a tag, or {build: <path of a Dockerfile>} to build it first.",
			"anyOf": []any{
				map[string]any{"type": "string"},
				map[string]any{"type": "object", "additionalProperties": false, "required": []string{"build"}, "properties": map[string]any{"build": str("The Dockerfile, relative to the repository.")}},
			},
		},
		"useEnv": map[string]any{
			"description": "For a database: the variable that receives its URL. For a connection: a map from its fields to variable names.",
			"anyOf": []any{
				map[string]any{"type": "string", "pattern": EnvNamePattern},
				map[string]any{"type": "object", "additionalProperties": map[string]any{"type": "string", "pattern": EnvNamePattern}},
			},
		},
		"connectionDef": map[string]any{
			"description": "The non-secret half of a connection. Its fields depend on its type; secret fields are never written in a file.",
			"type":        "object",
			"required":    []string{"type"},
			"properties":  map[string]any{"type": map[string]any{"enum": connectionTypeEnum()}},
		},
		"reserved": map[string]any{
			"description": "Reserved: planned but not implemented. The loader refuses it; see `keelson-agent capabilities`.",
			"deprecated":  true,
			"not":         map[string]any{},
		},
	}
}

func connectionTypeEnum() []string {
	var out []string
	for _, t := range ConnectionTypes() {
		if t.Scope == ScopeAgent {
			out = append(out, t.Name)
		}
	}
	return out
}

// object describes a struct: its keys, and nothing else.
func (g *schemaGen) object(t reflect.Type, top bool) map[string]any {
	props := map[string]any{}
	for _, f := range fieldsOf(t) {
		var prop map[string]any
		if f.Reserved != "" {
			prop = ref("reserved")
			fam, name := reservedCapability(f.Reserved)
			if c, ok := Lookup(fam, name); ok {
				prop = map[string]any{"description": "Reserved (planned): " + c.Summary + ".", "allOf": []any{prop}}
			}
		} else {
			prop = g.of(f.Type)
			if doc := g.docs(f.Owner, f.GoName); doc != "" {
				prop = withDescription(prop, doc)
			}
		}
		props[f.Key] = prop
	}
	out := map[string]any{"type": "object", "additionalProperties": false, "properties": props}
	if doc := g.docs(t.Name(), ""); doc != "" && !top {
		out["description"] = doc
	}
	return out
}

func withDescription(s map[string]any, doc string) map[string]any {
	if _, isRef := s["$ref"]; isRef {
		return map[string]any{"description": doc, "allOf": []any{s}}
	}
	if _, has := s["description"]; !has {
		s["description"] = doc
	}
	return s
}

// service describes a service as one of its kinds, told apart by the constant `kind`.
func (g *schemaGen) service() map[string]any {
	if _, done := g.defs["Service"]; !done {
		g.defs["Service"] = nil
		var variants []any
		kinds := []string{"container", "static", "files", "job", "database"}
		sort.Strings(kinds)
		for _, kind := range kinds {
			spec := reflect.TypeOf(newSpec(kind)).Elem()
			obj := g.object(spec, false)
			obj["required"] = []string{"kind"}
			obj["properties"].(map[string]any)["kind"] = map[string]any{"const": kind}
			variants = append(variants, obj)
		}
		g.defs["Service"] = map[string]any{
			"description": "A thing of the project, with a kind: container, static, files, job or database.",
			"oneOf":       variants,
		}
	}
	return ref("Service")
}

// of describes the values of a Go type.
func (g *schemaGen) of(t reflect.Type) map[string]any {
	t = indirect(t)
	switch t {
	case durationType:
		return ref("duration")
	case sizeType:
		return ref("size")
	case portSpecType:
		return ref("port")
	case stringList:
		return ref("stringList")
	case imageRefType:
		return ref("imageRef")
	case useEnvType:
		return ref("useEnv")
	case connDefType:
		return ref("connectionDef")
	case serviceType:
		return g.service()
	case nodeType:
		return map[string]any{}
	}
	switch t.Kind() {
	case reflect.String:
		return map[string]any{"type": "string"}
	case reflect.Bool:
		return map[string]any{"type": "boolean"}
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return map[string]any{"type": "integer"}
	case reflect.Float32, reflect.Float64:
		return map[string]any{"type": "number"}
	case reflect.Slice, reflect.Array:
		return map[string]any{"type": "array", "items": g.of(t.Elem())}
	case reflect.Map:
		return map[string]any{"type": "object", "additionalProperties": g.of(t.Elem())}
	case reflect.Struct:
		if t.Name() == "" {
			return g.object(t, false)
		}
		if _, done := g.defs[t.Name()]; !done {
			g.defs[t.Name()] = nil // a type that holds itself must not be described again while it is described
			g.defs[t.Name()] = g.object(t, false)
		}
		return ref(t.Name())
	}
	return map[string]any{} // any value
}

func ref(name string) map[string]any {
	return map[string]any{"$ref": "#/$defs/" + strings.TrimPrefix(name, "#/$defs/")}
}
