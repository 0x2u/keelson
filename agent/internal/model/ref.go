package model

import (
	"fmt"
	"strings"
)

// Ref identifies one service of one environment of one project: "project/service@environment". It is the key of everything
// the agent keeps about a running thing: its deployments, its state, its secrets, its container and its labels. A Ref never
// changes (renaming is creating); the names that make it are validated with NamePattern.
type Ref struct {
	Project string `json:"project"`
	Service string `json:"service"`
	Env     string `json:"env"`
}

// Labels the agent puts on everything it creates, so that what exists is read back from Docker and never parsed from a name.
const (
	LabelManaged    = "keelson.managed"
	LabelProject    = "keelson.project"
	LabelService    = "keelson.service"
	LabelEnv        = "keelson.env"
	LabelDeployment = "keelson.deployment"
	LabelRole       = "keelson.role"
	// LabelBuilt marks an image the agent built (and, inherited, its containers): what a clean up may remove.
	LabelBuilt = "keelson.built"
)

// Roles of a container the agent runs, in LabelRole.
const (
	RoleService  = "service" // the version that serves
	RoleStep     = "step"    // a throwaway container of a step or a job
	RolePrevious = "previous"
)

// String is "project/service@environment".
func (r Ref) String() string { return r.Project + "/" + r.Service + "@" + r.Env }

// Valid reports whether the three names are well formed.
func (r Ref) Valid() bool { return ValidName(r.Project) && ValidName(r.Service) && ValidName(r.Env) }

// ParseRef reads "project/service@environment". The environment may be left out and is then production.
func ParseRef(s string) (Ref, error) {
	proj, rest, ok := strings.Cut(s, "/")
	if !ok {
		return Ref{}, fmt.Errorf("%q is not a service reference: write project/service or project/service@environment", s)
	}
	svc, env, hasEnv := strings.Cut(rest, "@")
	if !hasEnv {
		env = EnvProduction
	}
	r := Ref{Project: proj, Service: svc, Env: env}
	if !r.Valid() {
		return Ref{}, fmt.Errorf("%q is not a service reference: names are lowercase letters, digits, '-' or '_'", s)
	}
	return r, nil
}

// Base is the name of what runs for this reference: "project-service" in production, "project-service-env" elsewhere. It is
// what containers, volumes and directories are named after. Two references can have the same Base (project "a-b" with
// service "c", project "a" with service "b-c"): Config.Check refuses that, and the labels, not the name, say what a
// container is.
func (r Ref) Base() string {
	if r.Env == EnvProduction {
		return r.Project + "-" + r.Service
	}
	return r.Project + "-" + r.Service + "-" + r.Env
}

// JobImages is the repository of the images built for a job. The environments of the job share it, so that a promotion
// runs in one what ran in another.
func (r Ref) JobImages() string { return "keelson-local/" + r.Project + "-" + r.Service }

// Volume is the Docker volume of a volume the project declares, for this reference's environment:
// keelson-<project>-<env>-<name>.
func (r Ref) Volume(name string) string {
	return "keelson-" + r.Project + "-" + r.Env + "-" + name
}

// Labels are the Docker labels of a container of this reference.
func (r Ref) Labels(role string) map[string]string {
	return map[string]string{
		LabelManaged: "true",
		LabelProject: r.Project,
		LabelService: r.Service,
		LabelEnv:     r.Env,
		LabelRole:    role,
	}
}

// Of builds a Ref.
func Of(project, service, env string) Ref {
	if env == "" {
		env = EnvProduction
	}
	return Ref{Project: project, Service: service, Env: env}
}
