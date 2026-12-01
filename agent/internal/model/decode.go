package model

import (
	"fmt"
	"regexp"
	"strconv"

	"gopkg.in/yaml.v3"
)

// Types of the schema that read themselves because their YAML has more than one shape.

// UnmarshalYAML reads a string or a list of strings.
func (l *StringList) UnmarshalYAML(n *yaml.Node) error {
	n = deref(n)
	switch n.Kind {
	case yaml.ScalarNode:
		var s string
		if err := n.Decode(&s); err != nil {
			return typeError(n, "expected a name or a list of names")
		}
		*l = StringList{s}
		return nil
	case yaml.SequenceNode:
		out := make(StringList, 0, len(n.Content))
		for _, c := range n.Content {
			c = deref(c)
			if c.Kind != yaml.ScalarNode {
				return typeError(c, "expected a name")
			}
			out = append(out, c.Value)
		}
		*l = out
		return nil
	}
	return typeError(n, "expected a name or a list of names")
}

// UnmarshalYAML reads an image name, or {build: <Dockerfile>}.
func (i *ImageRef) UnmarshalYAML(n *yaml.Node) error {
	n = deref(n)
	switch n.Kind {
	case yaml.ScalarNode:
		*i = ImageRef{Name: n.Value}
		return nil
	case yaml.MappingNode:
		for k := 0; k+1 < len(n.Content); k += 2 {
			if n.Content[k].Value != "build" {
				return typeError(n.Content[k], "unknown key %q: an image is a name or {build: <Dockerfile>}", n.Content[k].Value)
			}
		}
		*i = ImageRef{Build: text(n, "build")}
		if i.Build == "" {
			return typeError(n, "image.build needs the path of a Dockerfile")
		}
		return nil
	}
	return typeError(n, "an image is a name or {build: <Dockerfile>}")
}

// UnmarshalYAML reads the variable of a database URL (a string) or a map from connection fields to variables.
func (e *UseEnv) UnmarshalYAML(n *yaml.Node) error {
	n = deref(n)
	switch n.Kind {
	case yaml.ScalarNode:
		*e = UseEnv{Single: n.Value}
		return nil
	case yaml.MappingNode:
		m := map[string]string{}
		for k := 0; k+1 < len(n.Content); k += 2 {
			v := deref(n.Content[k+1])
			if v.Kind != yaml.ScalarNode {
				return typeError(v, "env.%s must be a variable name", n.Content[k].Value)
			}
			m[n.Content[k].Value] = v.Value
		}
		*e = UseEnv{Map: m}
		return nil
	}
	return typeError(n, "env is a variable name or a map from fields to variable names")
}

// UnmarshalYAML reads a connection's non-secret half. Which keys it may have depends on its type, so the keys are
// collected here and checked against the type by the validator.
func (c *ConnectionDef) UnmarshalYAML(n *yaml.Node) error {
	n = deref(n)
	c.Line = n.Line
	if n.Kind != yaml.MappingNode {
		return typeError(n, "a connection is a mapping with a type")
	}
	c.Fields = map[string]string{}
	for k := 0; k+1 < len(n.Content); k += 2 {
		key, v := n.Content[k].Value, deref(n.Content[k+1])
		switch key {
		case "type":
			c.Type = v.Value
		case "keys":
			for _, it := range items(v) {
				c.Keys = append(c.Keys, deref(it).Value)
			}
		case "values":
			c.Values = map[string]string{}
			if v.Kind == yaml.MappingNode {
				for j := 0; j+1 < len(v.Content); j += 2 {
					c.Values[v.Content[j].Value] = deref(v.Content[j+1]).Value
				}
			}
		default:
			if v.Kind != yaml.ScalarNode {
				return typeError(v, "%s must be a single value", key)
			}
			c.Fields[key] = v.Value
		}
	}
	return nil
}

var lineInError = regexp.MustCompile(`^line (\d+): (.*)$`)

// typeError is an error of the value of node n, in the form the YAML library collects with the others of a document.
func typeError(n *yaml.Node, format string, args ...any) error {
	return &yaml.TypeError{Errors: []string{fmt.Sprintf("line %d: %s", n.Line, fmt.Sprintf(format, args...))}}
}

// issuesFromYAML turns an error of the YAML library into issues with their line.
func issuesFromYAML(err error, root string) []Issue {
	var out []Issue
	if te, ok := err.(*yaml.TypeError); ok {
		for _, e := range te.Errors {
			is := Issue{Severity: SeverityError, Path: root, Code: CodeBadValue, Message: e}
			if m := lineInError.FindStringSubmatch(e); m != nil {
				is.Line, _ = strconv.Atoi(m[1])
				is.Message = m[2]
			}
			out = append(out, is)
		}
		return out
	}
	return []Issue{{Severity: SeverityError, Path: root, Code: CodeSyntax, Message: err.Error()}}
}
