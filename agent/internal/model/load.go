package model

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// Files and directories of a server's configuration.
const (
	ServerFileName  = "server.yaml"
	ProjectsDirName = "projects.d"
)

// ParseServer reads and validates a server file. A document with an error issue is refused whole: the returned server is
// nil, the issues list everything that is wrong.
func ParseServer(data []byte, file string) (*Server, Issues) {
	docs, issues := splitDocuments(data, file, "server")
	if len(issues) > 0 || len(docs) == 0 {
		if len(docs) == 0 && len(issues) == 0 {
			issues = Issues{{Severity: SeverityError, Path: "server", File: file, Code: CodeSyntax, Message: "the file is empty"}}
		}
		return nil, issues
	}
	if len(docs) > 1 {
		return nil, Issues{{Severity: SeverityError, Path: "server", File: file, Line: docs[1].Line, Code: CodeSchema, Message: "a server file holds one document"}}
	}
	top := docs[0]
	root := text(top, "server")
	if root == "" {
		root = "server"
	}
	if is := schemaIssue(top, root, file); is != nil {
		return nil, Issues{*is}
	}
	w := &walker{root: root}
	w.walk(top, reflect.TypeOf(Server{}), "")
	if len(w.out) > 0 {
		return nil, stamp(w.out, file)
	}
	var s Server
	if err := top.Decode(&s); err != nil {
		return nil, stamp(issuesFromYAML(err, root), file)
	}
	s.node = top
	out := stamp(s.validate(), file)
	if out.Errors() > 0 {
		return nil, out
	}
	return &s, out
}

// ParseProjects reads and validates a project file: one or more documents. Every document is checked, so the issues of
// all of them are reported together; the projects are returned only when there is no error at all.
func ParseProjects(data []byte, file string) ([]*Project, Issues) {
	docs, issues := splitDocuments(data, file, "project")
	if len(issues) > 0 {
		return nil, issues
	}
	if len(docs) == 0 {
		return nil, Issues{{Severity: SeverityError, Path: "project", File: file, Code: CodeSyntax, Message: "the file is empty"}}
	}
	var (
		out  []*Project
		all  Issues
		seen = map[string]bool{}
	)
	for _, top := range docs {
		p, is := parseProject(top, file)
		all = append(all, is...)
		if p == nil {
			continue
		}
		if seen[p.Name] {
			all = append(all, stamp([]Issue{{Severity: SeverityError, Path: p.Name, Line: top.Line, Code: CodeDuplicate, Message: fmt.Sprintf("project %q is defined twice in this file", p.Name)}}, file)...)
			continue
		}
		seen[p.Name] = true
		out = append(out, p)
	}
	if all.Errors() > 0 {
		return nil, all
	}
	return out, all
}

func parseProject(top *yaml.Node, file string) (*Project, Issues) {
	root := text(top, "project")
	if root == "" {
		return nil, Issues{{Severity: SeverityError, Path: "project", File: file, Line: top.Line, Code: CodeRequired, Message: "a project document needs `project: <name>`"}}
	}
	if is := schemaIssue(top, root, file); is != nil {
		return nil, Issues{*is}
	}
	w := &walker{root: root}
	w.walk(top, reflect.TypeOf(Project{}), "")
	if len(w.out) > 0 {
		return nil, stamp(w.out, file)
	}
	var p Project
	if err := top.Decode(&p); err != nil {
		return nil, stamp(issuesFromYAML(err, root), file)
	}
	p.Line = top.Line
	p.node = top
	for name, s := range p.Services {
		if s != nil {
			s.Name = name
		}
	}
	for envName, e := range p.Environments {
		if e == nil {
			continue
		}
		e.patches = map[string]*yaml.Node{}
		sv := deref(value(value(value(top, "environments"), envName), "services"))
		if sv == nil || sv.Kind != yaml.MappingNode {
			continue
		}
		for i := 0; i+1 < len(sv.Content); i += 2 {
			e.patches[sv.Content[i].Value] = sv.Content[i+1]
		}
	}
	out := p.validate()
	if out.Errors() > 0 {
		return nil, stamp(out, file)
	}
	return &p, stamp(out, file)
}

// splitDocuments splits a file into its YAML documents; a syntax error is reported once.
func splitDocuments(data []byte, file, what string) ([]*yaml.Node, Issues) {
	dec := yaml.NewDecoder(bytes.NewReader(data))
	var docs []*yaml.Node
	for {
		var n yaml.Node
		err := dec.Decode(&n)
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, stamp(issuesFromYAML(err, what), file)
		}
		top := &n
		if top.Kind == yaml.DocumentNode && len(top.Content) == 1 {
			top = top.Content[0]
		}
		top = deref(top)
		if top.Kind != yaml.MappingNode {
			return nil, Issues{{Severity: SeverityError, Path: what, File: file, Line: top.Line, Code: CodeSyntax, Message: "a document must be a mapping"}}
		}
		docs = append(docs, top)
	}
	return docs, nil
}

// schemaIssue checks the schema version and the declared kind of a document.
func schemaIssue(top *yaml.Node, root, file string) *Issue {
	v := value(top, "schema")
	if v == nil {
		return &Issue{Severity: SeverityError, Path: root, File: file, Line: top.Line, Code: CodeSchema,
			Message: fmt.Sprintf("this file has no `schema: %d`: only the current schema is read, see the documentation of the file format", SchemaVersion)}
	}
	if text(top, "schema") != fmt.Sprint(SchemaVersion) {
		return &Issue{Severity: SeverityError, Path: root, File: file, Line: v.Line, Code: CodeSchema,
			Message: fmt.Sprintf("schema %q is not supported: this version reads only schema %d", text(top, "schema"), SchemaVersion)}
	}
	return nil
}

func stamp(is []Issue, file string) Issues {
	for i := range is {
		if is[i].File == "" {
			is[i].File = file
		}
	}
	return is
}

// Config is the whole configuration of one server: its file and its projects.
type Config struct {
	Server   *Server
	Projects []*Project
}

// LoadDir reads dir/server.yaml and dir/projects.d/*.yaml. A missing server.yaml is an error; a missing projects.d is an
// empty list. Every file is read and every issue reported together; the configuration is returned only without errors.
// Project names must be unique across files.
func LoadDir(dir string) (*Config, Issues) {
	var all Issues
	cfg := &Config{}
	sp := filepath.Join(dir, ServerFileName)
	data, err := os.ReadFile(sp)
	if err != nil {
		return nil, Issues{{Severity: SeverityError, Path: "server", File: sp, Code: CodeSyntax, Message: err.Error()}}
	}
	srv, is := ParseServer(data, sp)
	all = append(all, is...)
	cfg.Server = srv

	entries, err := os.ReadDir(filepath.Join(dir, ProjectsDirName))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, append(all, Issue{Severity: SeverityError, Path: ProjectsDirName, File: dir, Code: CodeSyntax, Message: err.Error()})
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && (strings.HasSuffix(e.Name(), ".yaml") || strings.HasSuffix(e.Name(), ".yml")) {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	owner := map[string]string{}
	for _, name := range names {
		path := filepath.Join(dir, ProjectsDirName, name)
		b, err := os.ReadFile(path)
		if err != nil {
			all = append(all, Issue{Severity: SeverityError, Path: name, File: path, Code: CodeSyntax, Message: err.Error()})
			continue
		}
		ps, is := ParseProjects(b, path)
		all = append(all, is...)
		for _, p := range ps {
			if prev, dup := owner[p.Name]; dup {
				all = append(all, Issue{Severity: SeverityError, Path: p.Name, File: path, Line: p.Line, Code: CodeDuplicate, Message: fmt.Sprintf("project %q is also defined in %s", p.Name, prev)})
				continue
			}
			owner[p.Name] = path
			cfg.Projects = append(cfg.Projects, p)
		}
	}
	if all.Errors() > 0 {
		return nil, all
	}
	return cfg, all
}
