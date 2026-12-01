package model

import "gopkg.in/yaml.v3"

// Helpers on YAML nodes: the loader walks the tree next to the Go types so that every problem carries the line of the
// key that caused it.

// deref follows an alias to the node it stands for.
func deref(n *yaml.Node) *yaml.Node {
	for n != nil && n.Kind == yaml.AliasNode && n.Alias != nil {
		n = n.Alias
	}
	return n
}

// entry finds a key of a mapping: its key node, its value node and the index of the key in Content. Nils and -1 when
// the key is not there (or n is not a mapping).
func entry(m *yaml.Node, key string) (k, v *yaml.Node, idx int) {
	m = deref(m)
	if m == nil || m.Kind != yaml.MappingNode {
		return nil, nil, -1
	}
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == key && m.Content[i].Kind == yaml.ScalarNode {
			return m.Content[i], m.Content[i+1], i
		}
	}
	return nil, nil, -1
}

// value is the value node of a key, nil when absent.
func value(m *yaml.Node, key string) *yaml.Node {
	_, v, _ := entry(m, key)
	return v
}

// text is the scalar text of a key's value, "" when absent or not a scalar.
func text(m *yaml.Node, key string) string {
	if v := deref(value(m, key)); v != nil && v.Kind == yaml.ScalarNode {
		return v.Value
	}
	return ""
}

// items are the entries of a sequence node (nil when it is not one).
func items(n *yaml.Node) []*yaml.Node {
	n = deref(n)
	if n != nil && n.Kind == yaml.SequenceNode {
		return n.Content
	}
	return nil
}
