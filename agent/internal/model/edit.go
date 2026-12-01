package model

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"math"
	"reflect"
	"slices"
	"sort"
	"strconv"

	"gopkg.in/yaml.v3"
)

// The edit layer changes a project or server file the way a person would: by a path of keys, leaving comments, the order
// of the keys, the quoting and the flow or block style of everything it does not touch as written. The document is the
// YAML tree; it is rendered again only after an edit (an untouched document renders byte for byte), and then in the
// encoder's layout: two-space indentation, and the blank lines between entries are not kept.
//
// A path is a list of keys. In the methods of Document its elements are strings; a string is the index of an element
// when it stands in a sequence ("0"). In an Op they are strings for mapping keys and integers for sequence indexes.
// A path never goes through an alias: edit the anchor.

// Operations of an Op.
const (
	OpSet    = "set"
	OpDelete = "delete"
	OpInsert = "insert"
)

// Op is one edit of a document.
type Op struct {
	// Op is set, delete or insert.
	Op string `json:"op"`
	// Path leads to the key or the element: strings for the keys of mappings, integers for the indexes of sequences.
	Path []any `json:"path"`
	// Value is what set writes and insert adds: plain data (maps, lists, strings, numbers, booleans).
	Value any `json:"value,omitempty"`
	// Index is where insert puts the value in the sequence the path leads to: 0 to the length, or -1 for the end.
	Index int `json:"index,omitempty"`
}

// OpError says which operation of a list could not be applied, and why. Nothing was changed.
type OpError struct {
	Index int
	Op    Op
	Err   error
}

func (e *OpError) Error() string {
	return fmt.Sprintf("operation %d (%s %s): %v", e.Index, e.Op.Op, pathOf(e.Op.Path), e.Err)
}

func (e *OpError) Unwrap() error { return e.Err }

// ErrInvalid is returned by Apply when the edit would leave the document invalid. The issues come with it.
var ErrInvalid = errors.New("the edit would make the document invalid")

// Document is one project or server document with its comments.
type Document struct {
	kind string
	// doc is the document node; its only child is the top mapping.
	doc *yaml.Node
	// src is the text as it was read, while nothing changed it. Nil for a document that was read with others.
	src   []byte
	dirty bool
}

// File is a file of several documents (a project file may hold more than one).
type File struct {
	docs []*Document
	src  []byte
}

// OpenDocument reads a file that holds exactly one document: a project, or a server (the `kind` key says which; without
// it a document with a `project` key is a project). It only reads YAML: the schema is checked by Validate and Apply.
func OpenDocument(data []byte) (*Document, error) {
	f, err := OpenFile(data)
	if err != nil {
		return nil, err
	}
	if len(f.docs) != 1 {
		return nil, fmt.Errorf("the file holds %d documents: open it with OpenFile", len(f.docs))
	}
	d := f.docs[0]
	d.src = bytes.Clone(data)
	return d, nil
}

// OpenFile reads a file of one or more documents. Every document must be a mapping.
func OpenFile(data []byte) (*File, error) {
	dec := yaml.NewDecoder(bytes.NewReader(data))
	f := &File{src: bytes.Clone(data)}
	for {
		var n yaml.Node
		err := dec.Decode(&n)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, Issues(issuesFromYAML(err, "document"))
		}
		if n.Kind == 0 {
			continue
		}
		if n.Kind != yaml.DocumentNode || len(n.Content) != 1 || n.Content[0].Kind != yaml.MappingNode {
			return nil, errors.New("a document must be a mapping")
		}
		f.docs = append(f.docs, &Document{kind: docKind(n.Content[0]), doc: &n})
	}
	if len(f.docs) == 0 {
		return nil, errors.New("the file is empty")
	}
	return f, nil
}

func docKind(top *yaml.Node) string {
	switch k := text(top, "kind"); k {
	case DocServer, DocProject:
		return k
	}
	if value(top, "project") != nil {
		return DocProject
	}
	return DocServer
}

// Documents are the documents of the file, in order. Editing one edits the file.
func (f *File) Documents() []*Document { return f.docs }

// Project returns the document of a project, nil when the file has none of this name.
func (f *File) Project(name string) *Document {
	for _, d := range f.docs {
		if d.kind == DocProject && d.Name() == name {
			return d
		}
	}
	return nil
}

// Render is the text of the file: as it was read until a document is edited, then every document in turn.
func (f *File) Render() []byte {
	dirty := false
	for _, d := range f.docs {
		dirty = dirty || d.dirty
	}
	if !dirty {
		return bytes.Clone(f.src)
	}
	var out bytes.Buffer
	for i, d := range f.docs {
		if i > 0 {
			out.WriteString("---\n")
		}
		out.Write(d.Render())
	}
	return out.Bytes()
}

// Hash is the sha256 of the text of the file, in hexadecimal.
func (f *File) Hash() string { return hashOf(f.Render()) }

func hashOf(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func (d *Document) top() *yaml.Node { return d.doc.Content[0] }

// Kind is DocProject or DocServer.
func (d *Document) Kind() string { return d.kind }

// Name is the name of the project, or of the server ("" when the file does not name it).
func (d *Document) Name() string {
	if d.kind == DocProject {
		return text(d.top(), "project")
	}
	return text(d.top(), "server")
}

// Render is the text of the document: as it was read until an edit changed it.
func (d *Document) Render() []byte {
	if !d.dirty && d.src != nil {
		return bytes.Clone(d.src)
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	// A tree this package edited always encodes: the edits only build scalars, mappings and sequences.
	if err := enc.Encode(d.doc); err != nil {
		panic("model: cannot render a document: " + err.Error())
	}
	_ = enc.Close()
	return buf.Bytes()
}

// Hash is the sha256 of the rendered text, in hexadecimal: what a client sends back to say which version it edited.
func (d *Document) Hash() string { return hashOf(d.Render()) }

// Validate checks the document as it stands, with ParseProjects or ParseServer. The lines are those of Render.
func (d *Document) Validate() Issues {
	if d.kind == DocServer {
		_, is := ParseServer(d.Render(), "")
		return is
	}
	_, is := ParseProjects(d.Render(), "")
	return is
}

// Get returns what is at a path as plain data (maps, lists and scalars), and whether anything is there. No path is the
// whole document.
func (d *Document) Get(path ...string) (any, bool) {
	n := d.top()
	for _, k := range path {
		if n = deref(n); n == nil {
			return nil, false
		}
		if n, _ = step(n, k); n == nil {
			return nil, false
		}
	}
	var v any
	if err := deref(n).Decode(&v); err != nil {
		return nil, false
	}
	return v, true
}

// Set writes a value at a path, creating the mappings on the way, and replaces what was there. It does not validate.
func (d *Document) Set(path []string, value any) error {
	return d.change(Op{Op: OpSet, Path: anyPath(path), Value: value})
}

// Delete removes a key or an element. It does not validate.
func (d *Document) Delete(path []string) error {
	return d.change(Op{Op: OpDelete, Path: anyPath(path)})
}

// Insert adds a value to the sequence at a path (created when the key is missing) at index, 0 to the length or -1 for the
// end. It does not validate.
func (d *Document) Insert(path []string, index int, value any) error {
	return d.change(Op{Op: OpInsert, Path: anyPath(path), Index: index, Value: value})
}

func anyPath(p []string) []any {
	out := make([]any, len(p))
	for i, s := range p {
		out[i] = s
	}
	return out
}

// Apply makes every edit or none. The result is rendered and checked like a file: when it has an error the document is not
// changed, and the issues (with the lines of the text the edit would have produced) come back with ErrInvalid. An edit that
// cannot be made (a path that is not there, a value in the wrong place) is an *OpError. The issues of a valid result are
// its warnings. The name of a project never changes: an edit that renames it is refused.
func (d *Document) Apply(ops []Op) (Issues, error) {
	next, err := d.clone()
	if err != nil {
		return nil, err
	}
	for i, op := range ops {
		if err := next.apply(op); err != nil {
			return nil, &OpError{Index: i, Op: op, Err: err}
		}
	}
	if next.Name() != d.Name() {
		return nil, fmt.Errorf("the name of a %s never changes (it is %q): create another instead", d.kind, d.Name())
	}
	issues := next.Validate()
	if issues.Errors() > 0 {
		return issues, ErrInvalid
	}
	if len(ops) > 0 {
		d.doc, d.dirty = next.doc, true
	}
	return issues, nil
}

// change applies operations without validating, all or none.
func (d *Document) change(ops ...Op) error {
	next, err := d.clone()
	if err != nil {
		return err
	}
	for i, op := range ops {
		if err := next.apply(op); err != nil {
			return &OpError{Index: i, Op: op, Err: err}
		}
	}
	d.doc, d.dirty = next.doc, true
	return nil
}

// clone is a copy to edit while the document stays as it is.
func (d *Document) clone() (*Document, error) {
	c, err := OpenFile(d.Render())
	if err != nil {
		return nil, err
	}
	return c.docs[0], nil
}

// apply edits the tree in place. A document that fails half way is thrown away by its caller.
func (d *Document) apply(op Op) error {
	path, err := normalizePath(op.Path)
	if err != nil {
		return err
	}
	if len(path) == 0 {
		return errors.New("the path is empty")
	}
	d.dirty = true
	rootType := reflect.TypeOf(Project{})
	if d.kind == DocServer {
		rootType = reflect.TypeOf(Server{})
	}
	cur := cursor{n: d.top(), t: rootType}
	switch op.Op {
	case OpSet:
		parent, err := cur.descend(path[:len(path)-1], yaml.MappingNode)
		if err != nil {
			return err
		}
		return parent.put(path[len(path)-1], op.Value)
	case OpDelete:
		parent, err := cur.descend(path[:len(path)-1], 0)
		if err != nil {
			return err
		}
		return parent.remove(path[len(path)-1])
	case OpInsert:
		seq, err := cur.descend(path, yaml.SequenceNode)
		if err != nil {
			return err
		}
		return seq.insert(op.Index, op.Value)
	}
	return fmt.Errorf("unknown operation %q: use set, delete or insert", op.Op)
}

// normalizePath accepts strings and integers (JSON numbers arrive as float64).
func normalizePath(p []any) ([]any, error) {
	out := make([]any, len(p))
	for i, k := range p {
		switch k := k.(type) {
		case string:
			out[i] = k
		case int:
			out[i] = k
		case int64:
			out[i] = int(k)
		case float64:
			if k != math.Trunc(k) || math.Abs(k) > 1<<31 {
				return nil, fmt.Errorf("path element %d is %v: an index is a whole number", i, k)
			}
			out[i] = int(k)
		default:
			return nil, fmt.Errorf("path element %d is %T: a key is a string, an index an integer", i, k)
		}
	}
	return out, nil
}

// ---- walking the tree ------------------------------------------------------------------------------------------------

// cursor is a node and the Go type of the schema it stands for (nil when the schema does not say: the patch of an
// environment, the content of an opaque type).
type cursor struct {
	n *yaml.Node
	t reflect.Type
}

// step finds the child of a node: a key of a mapping, an index of a sequence (a string that is a number, or an integer
// carried by a string). It returns the position of the child in Content too.
func step(n *yaml.Node, k any) (*yaml.Node, int) {
	switch n.Kind {
	case yaml.MappingNode:
		if key, ok := k.(string); ok {
			_, v, i := entry(n, key)
			return v, i
		}
	case yaml.SequenceNode:
		i, ok := k.(int)
		if s, isStr := k.(string); isStr {
			var err error
			i, err = strconv.Atoi(s)
			ok = err == nil
		}
		if ok && i >= 0 && i < len(n.Content) {
			return n.Content[i], i
		}
	}
	return nil, -1
}

func isNull(n *yaml.Node) bool {
	return n.Kind == yaml.ScalarNode && (n.Tag == "!!null" || (n.Value == "" && n.Tag == ""))
}

func emptyOf(kind yaml.Kind) *yaml.Node {
	if kind == yaml.SequenceNode {
		return &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
	}
	return &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
}

// descend follows path from the cursor. A missing key of a mapping, or one that holds null, is created as a mapping, and
// the last one as `leaf` (a sequence for insert); leaf 0 creates nothing.
func (c cursor) descend(path []any, leaf yaml.Kind) (cursor, error) {
	for i, k := range path {
		if c.n.Kind == yaml.AliasNode {
			return c, fmt.Errorf("%s goes through an alias: edit the anchor", pathOf(path[:i]))
		}
		child, _ := step(c.n, k)
		want := yaml.MappingNode
		if i == len(path)-1 && leaf != 0 {
			want = leaf
		}
		create := i < len(path)-1 || leaf != 0
		switch {
		case child == nil && !create:
			return c, fmt.Errorf("%s is not in the document", pathOf(path[:i+1]))
		case child == nil:
			key, ok := k.(string)
			if c.n.Kind != yaml.MappingNode || !ok {
				return c, fmt.Errorf("%s is not in the document", pathOf(path[:i+1]))
			}
			child = emptyOf(want)
			c.addKey(key, child)
		case isNull(child) && create:
			old := *child
			*child = *emptyOf(want)
			child.HeadComment, child.LineComment, child.FootComment = old.HeadComment, old.LineComment, old.FootComment
		}
		next := cursor{n: child, t: c.typeOfChild(k)}
		if next.n.Kind == yaml.AliasNode {
			return next, fmt.Errorf("%s goes through an alias: edit the anchor", pathOf(path[:i+1]))
		}
		c = next
	}
	if leaf != 0 && c.n.Kind != leaf {
		return c, fmt.Errorf("%s is not a %s", pathOf(path), kindName(leaf))
	}
	return c, nil
}

func kindName(k yaml.Kind) string {
	if k == yaml.SequenceNode {
		return "list"
	}
	return "mapping"
}

// typeOfChild is the schema type of a child of the cursor's node.
func (c cursor) typeOfChild(k any) reflect.Type {
	return typeOfChild(c.t, text(c.n, "kind"), k)
}

// typeOfChild looks a child type up in the schema. kind is the kind of the service when t is a service.
func typeOfChild(t reflect.Type, kind string, k any) reflect.Type {
	if t == nil {
		return nil
	}
	t = indirect(t)
	if opaque(t) {
		return nil
	}
	switch t.Kind() {
	case reflect.Struct:
		if t == serviceType {
			spec := newSpec(kind)
			if spec == nil {
				return nil
			}
			t = reflect.TypeOf(spec).Elem()
		}
		key, ok := k.(string)
		if !ok {
			return nil
		}
		for _, f := range fieldsOf(t) {
			if f.Key == key {
				return f.Type
			}
		}
	case reflect.Map, reflect.Slice:
		return t.Elem()
	}
	return nil
}

// addKey adds a key that is not in the cursor's mapping, where the schema puts it.
func (c cursor) addKey(key string, v *yaml.Node) {
	keyNode := &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: key}
	at := insertPosition(c.n, rankOf(c.t, text(c.n, "kind")), key)
	c.n.Content = slices.Insert(c.n.Content, at, keyNode, v)
}

// ---- the three edits -------------------------------------------------------------------------------------------------

// put writes the value at a key of a mapping or at an index of a sequence, replacing what is there.
func (c cursor) put(k any, value any) error {
	if c.n.Kind == yaml.AliasNode {
		return errors.New("the path goes through an alias: edit the anchor")
	}
	node, err := buildNode(value, c.typeOfChild(k))
	if err != nil {
		return err
	}
	switch c.n.Kind {
	case yaml.MappingNode:
		key, ok := k.(string)
		if !ok {
			return fmt.Errorf("%v is not a key: a mapping is indexed by names", k)
		}
		if old, i := step(c.n, key); old != nil {
			node.HeadComment, node.LineComment, node.FootComment = old.HeadComment, old.LineComment, old.FootComment
			c.n.Content[i+1] = node
			return nil
		}
		c.addKey(key, node)
		return nil
	case yaml.SequenceNode:
		old, i := step(c.n, k)
		if old == nil {
			return fmt.Errorf("%v is not an element of the list: use insert to add one", k)
		}
		node.HeadComment, node.LineComment, node.FootComment = old.HeadComment, old.LineComment, old.FootComment
		c.n.Content[i] = node
		return nil
	}
	return errors.New("the path goes through a value that is neither a mapping nor a list")
}

// remove deletes a key of a mapping or an element of a sequence.
func (c cursor) remove(k any) error {
	if c.n.Kind == yaml.AliasNode {
		return errors.New("the path goes through an alias: edit the anchor")
	}
	child, i := step(c.n, k)
	if child == nil {
		return fmt.Errorf("%v is not in the document", k)
	}
	switch c.n.Kind {
	case yaml.MappingNode:
		c.n.Content = slices.Delete(c.n.Content, i, i+2)
	case yaml.SequenceNode:
		c.n.Content = slices.Delete(c.n.Content, i, i+1)
	}
	return nil
}

// insert adds an element to the cursor's sequence.
func (c cursor) insert(index int, value any) error {
	n := len(c.n.Content)
	if index == -1 {
		index = n
	}
	if index < 0 || index > n {
		return fmt.Errorf("index %d is out of the list, which has %d elements (use -1 for the end)", index, n)
	}
	node, err := buildNode(value, typeOfChild(c.t, "", 0))
	if err != nil {
		return err
	}
	if n == 0 && node.Kind != yaml.ScalarNode {
		// `services: []`: the first mapping would otherwise stay in flow style, on one line.
		c.n.Style &^= yaml.FlowStyle
	}
	c.n.Content = slices.Insert(c.n.Content, index, node)
	return nil
}

// ---- building nodes --------------------------------------------------------------------------------------------------

// rankOf is the canonical position of every key of a type: the order of the fields of its struct.
func rankOf(t reflect.Type, kind string) map[string]int {
	if t == nil {
		return nil
	}
	t = indirect(t)
	if t == serviceType {
		spec := newSpec(kind)
		if spec == nil {
			return nil
		}
		t = reflect.TypeOf(spec).Elem()
	}
	if t.Kind() != reflect.Struct || opaque(t) {
		return nil
	}
	rank := map[string]int{}
	for i, f := range fieldsOf(t) {
		rank[f.Key] = i
	}
	return rank
}

// insertPosition is where a new key goes in a mapping so that the keys it knows stay in the order of the schema: after the
// last key that comes before it, else before the first that comes after it. A key the schema does not know goes last.
func insertPosition(m *yaml.Node, rank map[string]int, key string) int {
	r, known := rank[key]
	if !known {
		return len(m.Content)
	}
	after, before := -1, -1
	for i := 0; i+1 < len(m.Content); i += 2 {
		kr, ok := rank[m.Content[i].Value]
		switch {
		case !ok:
		case kr < r:
			after = i
		case kr > r && before < 0:
			before = i
		}
	}
	switch {
	case after >= 0:
		return after + 2
	case before >= 0:
		return before
	}
	return len(m.Content)
}

// buildNode turns plain data into a node. Maps come out with the keys the schema knows in its order, then the others
// alphabetically; whole numbers that JSON carried as floats come out as integers.
func buildNode(v any, t reflect.Type) (*yaml.Node, error) {
	switch x := v.(type) {
	case map[string]any:
		n := &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
		kind, _ := x["kind"].(string)
		rank := rankOf(t, kind)
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			ri, oi := rank[keys[i]]
			rj, oj := rank[keys[j]]
			switch {
			case oi && oj:
				return ri < rj
			case oi != oj:
				return oi
			}
			return keys[i] < keys[j]
		})
		for _, k := range keys {
			child, err := buildNode(x[k], typeOfChild(t, kind, k))
			if err != nil {
				return nil, fmt.Errorf("%s: %w", k, err)
			}
			n.Content = append(n.Content, &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: k}, child)
		}
		return n, nil
	case []any:
		n := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
		for i, e := range x {
			child, err := buildNode(e, typeOfChild(t, "", 0))
			if err != nil {
				return nil, fmt.Errorf("[%d]: %w", i, err)
			}
			n.Content = append(n.Content, child)
		}
		return n, nil
	case float64:
		if x == math.Trunc(x) && math.Abs(x) < 1<<53 {
			v = int64(x)
		}
	}
	var n yaml.Node
	if err := n.Encode(v); err != nil {
		return nil, err
	}
	return &n, nil
}
