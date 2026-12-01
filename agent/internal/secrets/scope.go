package secrets

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ErrBadName is returned for a scope or a connection whose names cannot be a file name: nothing outside the secrets
// directory is ever touched.
var ErrBadName = errors.New("invalid scope or connection name")

// Kind is the kind of a scope, from the least precise to the most precise (build and preview apart).
type Kind string

// The kinds of scope. A secret is looked up server, project, env, service: the most precise wins. Preview holds the
// secrets of every generated environment of a template and is the last word for them. Build holds the variables of a
// build: they are not secrets (a build argument ends up in the image's history), are not declared, and are never part of
// Effective.
const (
	KindServer  Kind = "server"
	KindProject Kind = "project"
	KindEnv     Kind = "env"
	KindService Kind = "service"
	KindPreview Kind = "preview"
	KindBuild   Kind = "build"
)

// Scope says where a value lives. It is a small comparable value built with the constructors below; the zero Scope is
// not a scope and every operation refuses it.
type Scope struct {
	kind    Kind
	project string
	service string
	env     string // for a preview scope: the template
}

// ServerScope is the scope of the whole server.
func ServerScope() Scope { return Scope{kind: KindServer} }

// ProjectScope is the scope of a project, in every environment.
func ProjectScope(project string) Scope { return Scope{kind: KindProject, project: project} }

// EnvScope is the scope of one environment of a project: "project/@env".
func EnvScope(project, env string) Scope { return Scope{kind: KindEnv, project: project, env: env} }

// ServiceScope is the scope of one service of one environment: "project/service@env".
func ServiceScope(ref model.Ref) Scope {
	return Scope{kind: KindService, project: ref.Project, service: ref.Service, env: ref.Env}
}

// PreviewScope is the scope shared by every environment generated from a template (the environment declared with
// `per: pull_request`).
func PreviewScope(project, template string) Scope {
	return Scope{kind: KindPreview, project: project, env: template}
}

// BuildScope holds the variables of the builds of a service.
func BuildScope(ref model.Ref) Scope {
	return Scope{kind: KindBuild, project: ref.Project, service: ref.Service, env: ref.Env}
}

// Kind is the kind of the scope.
func (s Scope) Kind() Kind { return s.kind }

// String is how the API writes a scope: "server", "project:shop", "env:shop/@staging", "service:shop/web@staging",
// "preview:shop/@previews", "build:shop/web@production". ParseScope reads it back.
func (s Scope) String() string {
	switch s.kind {
	case KindServer:
		return "server"
	case KindProject:
		return "project:" + s.project
	case KindEnv, KindPreview:
		return string(s.kind) + ":" + s.project + "/@" + s.env
	case KindService, KindBuild:
		return string(s.kind) + ":" + model.Of(s.project, s.service, s.env).String()
	}
	return ""
}

// MarshalText writes String.
func (s Scope) MarshalText() ([]byte, error) { return []byte(s.String()), nil }

// UnmarshalText reads what String writes.
func (s *Scope) UnmarshalText(b []byte) error {
	p, err := ParseScope(string(b))
	if err != nil {
		return err
	}
	*s = p
	return nil
}

// ParseScope reads what Scope.String writes.
func ParseScope(text string) (Scope, error) {
	bad := func() (Scope, error) {
		return Scope{}, fmt.Errorf("%q is not a scope: write server, project:<project>, env:<project>/@<env>, service:<project>/<service>@<env>, preview:<project>/@<template> or build:<project>/<service>@<env>", text)
	}
	kind, rest, _ := strings.Cut(text, ":")
	var s Scope
	switch Kind(kind) {
	case KindServer:
		if text != "server" {
			return bad()
		}
		return ServerScope(), nil
	case KindProject:
		s = ProjectScope(rest)
	case KindEnv, KindPreview:
		project, env, ok := strings.Cut(rest, "/@")
		if !ok {
			return bad()
		}
		s = Scope{kind: Kind(kind), project: project, env: env}
	case KindService, KindBuild:
		ref, err := model.ParseRef(rest)
		if err != nil {
			return bad()
		}
		s = Scope{kind: Kind(kind), project: ref.Project, service: ref.Service, env: ref.Env}
	default:
		return bad()
	}
	if _, err := s.relPath(); err != nil {
		return bad()
	}
	return s, nil
}

// relPath is the file of the scope under the secrets directory. Every name that goes into it is checked with the model's
// name pattern (no separator, no dot), so no scope can name a file outside the directory.
func (s Scope) relPath() (string, error) {
	ok := func(names ...string) bool {
		for _, n := range names {
			if !model.ValidName(n) {
				return false
			}
		}
		return true
	}
	switch s.kind {
	case KindServer:
		return "server.env", nil
	case KindProject:
		if ok(s.project) {
			return filepath.Join("projects", s.project, "project.env"), nil
		}
	case KindEnv:
		if ok(s.project, s.env) {
			return filepath.Join("projects", s.project, "env", s.env+".env"), nil
		}
	case KindPreview:
		if ok(s.project, s.env) {
			return filepath.Join("projects", s.project, "preview", s.env+".env"), nil
		}
	case KindService, KindBuild:
		if ok(s.project, s.service, s.env) {
			return filepath.Join("projects", s.project, string(s.kind), s.service+"@"+s.env+".env"), nil
		}
	}
	return "", ErrBadName
}
