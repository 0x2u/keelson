package deploy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
	"gopkg.in/yaml.v3"
)

// Errors of the observed containers.
var (
	// ErrNotObserved: the container is not one the server file lists under `observed`.
	ErrNotObserved = errors.New("the container is not listed under observed in the server file")
	// ErrNoContainer: the container does not exist.
	ErrNoContainer = errors.New("no such container")
	// ErrManaged: the container already belongs to keelson.
	ErrManaged = errors.New("the container is managed by keelson already")
)

// ObservedContainer is a container the server file lists under `observed`: visible, never changed.
type ObservedContainer struct {
	Name   string        `json:"name"`
	ID     string        `json:"id,omitempty"`
	Image  string        `json:"image,omitempty"`
	State  string        `json:"state,omitempty"`
	Status string        `json:"status,omitempty"`
	Ports  []docker.Port `json:"ports,omitempty"`
	// Missing says the file lists it and the engine has no container of that name.
	Missing bool `json:"missing,omitempty"`
}

// Observed lists the containers the server file asks to watch, in the file's order. A container that keelson manages is
// not an observed one (it is a service), and is left out: one it made (labelled), and one it adopted in place (the state of
// a service names it).
func (e *Engine) Observed(ctx context.Context) ([]ObservedContainer, error) {
	srv := e.config().Server
	if srv == nil || len(srv.Observed) == 0 {
		return []ObservedContainer{}, nil
	}
	list, err := e.eng.ListContainers(ctx, true)
	if err != nil {
		return nil, err
	}
	byName := make(map[string]docker.Container, len(list))
	for _, c := range list {
		byName[c.Name] = c
	}
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return nil, err
	}
	served := make(map[string]bool, len(states))
	for _, st := range states {
		served[st.Container] = true
	}
	out := make([]ObservedContainer, 0, len(srv.Observed))
	for _, o := range srv.Observed {
		c, ok := byName[o.Container]
		switch {
		case !ok:
			out = append(out, ObservedContainer{Name: o.Container, Missing: true})
		case c.Labels[model.LabelManaged] != "", served[c.Name]:
		default:
			out = append(out, ObservedContainer{Name: c.Name, ID: c.ID, Image: c.Image, State: c.State, Status: c.Status, Ports: c.Ports})
		}
	}
	return out, nil
}

// servedBy is the service whose state names the container, if any: a container adopted in place.
func (e *Engine) servedBy(ctx context.Context, container string) (model.Ref, bool, error) {
	states, err := e.st.ServiceStates(ctx, "")
	if err != nil {
		return model.Ref{}, false, err
	}
	for _, st := range states {
		if st.Container == container {
			return st.Ref, true, nil
		}
	}
	return model.Ref{}, false, nil
}

// AdoptSuggestion is a container service that describes a container keelson did not make. Nothing is written: the
// caller shows it, and puts it in the project's file if the operator agrees.
type AdoptSuggestion struct {
	// Ref is where the service would live: the production environment of the project.
	Ref model.Ref `json:"service"`
	// Container is the observed container it was read from.
	Container string `json:"container"`
	// Service is the service, as the model reads it; YAML is its node as it would be written in the project's file.
	Service *model.Service `json:"-"`
	YAML    string         `json:"yaml"`
	// Env are the names of the variables the container has. Their values are never read into the suggestion: each is
	// declared as a secret of the service, for the operator to give a value to.
	Env []string `json:"env"`
	// Warnings say what the suggestion cannot carry over, or carries over differently.
	Warnings []string `json:"warnings,omitempty"`
}

// Variables every image or engine sets: not the container's own settings.
var ambientEnv = []string{"PATH", "HOME", "HOSTNAME", "TERM", "PWD", "SHLVL"}

// secretName is what the name of a declared secret must match.
var secretName = regexp.MustCompile(model.EnvNamePattern)

// Adopt reads the real state of an observed container and suggests the container service of the project that would run
// it: its image, the names of its variables (never the values), its published ports, volumes and restart policy, and its
// command. The container is not touched, and the suggestion not written anywhere.
func (e *Engine) Adopt(ctx context.Context, container, project, service string) (AdoptSuggestion, error) {
	srv := e.config().Server
	if srv == nil || !slices.ContainsFunc(srv.Observed, func(o model.ObservedRef) bool { return o.Container == container }) {
		return AdoptSuggestion{}, ErrNotObserved
	}
	p := projectOf(e.config(), project)
	if p == nil {
		return AdoptSuggestion{}, fmt.Errorf("%w: project %s is not configured", ErrUnknownService, project)
	}
	if !model.ValidName(service) {
		return AdoptSuggestion{}, fmt.Errorf("%q is not a service name: names are lowercase letters, digits, '-' or '_'", service)
	}
	if p.Services[service] != nil {
		return AdoptSuggestion{}, fmt.Errorf("project %s has a service %s already", project, service)
	}
	det, err := e.eng.Inspect(ctx, container)
	if docker.IsNotFound(err) {
		return AdoptSuggestion{}, ErrNoContainer
	}
	if err != nil {
		return AdoptSuggestion{}, err
	}
	if det.Labels[model.LabelManaged] != "" {
		return AdoptSuggestion{}, ErrManaged
	}
	if ref, ok, err := e.servedBy(ctx, container); err != nil {
		return AdoptSuggestion{}, err
	} else if ok {
		return AdoptSuggestion{}, fmt.Errorf("%w: it serves %s", ErrManaged, ref)
	}

	sug := AdoptSuggestion{Ref: model.Of(project, service, ""), Container: container, Env: []string{}}
	top := newMapping()
	top.addString("kind", "container")
	if image := det.Image; image == "" || strings.HasPrefix(image, "sha256:") {
		sug.Warnings = append(sug.Warnings, "the container was made from an image id, not a name: write the image it comes from")
	} else {
		top.addString("image", image)
	}

	// A variable the image sets, with the image's value, is not a setting of the container: the image gives it again.
	fromImage := map[string]bool{}
	if det.ImageID != "" {
		if env, err := e.eng.ImageEnv(ctx, det.ImageID); err != nil {
			sug.Warnings = append(sug.Warnings, "the image could not be read: every variable of the container is declared, including those the image sets")
		} else {
			for _, kv := range env {
				fromImage[kv] = true
			}
		}
	}
	for _, kv := range det.Env {
		name, _, _ := strings.Cut(kv, "=")
		switch {
		case slices.Contains(ambientEnv, name), fromImage[kv]:
		case !secretName.MatchString(name):
			sug.Warnings = append(sug.Warnings, fmt.Sprintf("the variable %q has a name a secret cannot have: left out", name))
		default:
			sug.Env = append(sug.Env, name)
		}
	}
	slices.Sort(sug.Env)
	sug.Env = slices.Compact(sug.Env)
	if len(sug.Env) > 0 {
		top.addList("secrets", sug.Env)
		sug.Warnings = append(sug.Warnings, "the variables are declared as secrets: their values are not copied, set each one for the service")
	}

	run := newMapping()
	publish := suggestedPublish(det, &sug)
	if len(publish) > 0 {
		run.addList("publish", publish)
		// A fixed host port cannot be held by two containers: the new version replaces the old one in place.
		run.addString("strategy", model.StrategyReplace)
		run.addString("order", model.OrderStopFirst)
	}
	if volumes := suggestedVolumes(det, &sug); len(volumes) > 0 {
		run.addList("volumes", volumes)
	}
	policy := det.RestartPolicy
	if policy == "" {
		policy = "no"
	}
	if policy != model.DefaultRestart {
		run.addString("restart", policy)
	}
	if len(det.Cmd) > 0 {
		run.addList("command", det.Cmd)
	}
	if len(run.n.Content) > 0 {
		top.addNode("run", run.n)
	}

	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(top.n); err != nil {
		return AdoptSuggestion{}, err
	}
	if err := enc.Close(); err != nil {
		return AdoptSuggestion{}, err
	}
	sug.YAML = buf.String()
	var svc model.Service
	if err := yaml.Unmarshal(buf.Bytes(), &svc); err != nil {
		return AdoptSuggestion{}, fmt.Errorf("the suggested service does not read back: %w", err)
	}
	svc.Name = service
	sug.Service = &svc
	return sug, nil
}

// AdoptInPlace makes keelson manage a container it did not make, as it runs: once the project's file declares the service
// (Adopt suggested it), the state of the service is made to name the container, so that its status, logs and statistics,
// start, stop and restart, `enabled: false` and the proxy all act on it. The container is not stopped, recreated nor
// renamed: Docker cannot give a running container labels, so it is known by its name, and its id is kept with the state.
// The next deployment replaces it like any version that serves (and puts it back, under its own name, if it fails). No
// deployment is recorded: the adopted version is no rollback target once a deployment replaced it.
//
// It takes the service's turn, so that it cannot race a deployment, and refuses a service that has a state already (it
// was deployed), a container that is gone, one keelson made, and one another service already adopted.
func (e *Engine) AdoptInPlace(ctx context.Context, container string, ref model.Ref) error {
	in, err := e.instance(ctx, ref)
	if err != nil {
		return err
	}
	ct := in.Container()
	if ct == nil {
		return fmt.Errorf("%s is a %s service: only a container service adopts a container", ref, in.Service.Kind)
	}
	release, ok := e.hold(ref, "adopt")
	if !ok {
		return ErrBusy
	}
	defer release()
	if st, err := e.st.GetServiceState(ctx, ref); err == nil {
		return fmt.Errorf("%w: %s already serves %s from %s", ErrManaged, ref, st.Version, st.Container)
	} else if !isNotFound(err) {
		return err
	}
	det, err := e.eng.Inspect(ctx, container)
	if docker.IsNotFound(err) {
		return ErrNoContainer
	}
	if err != nil {
		return err
	}
	if det.Labels[model.LabelManaged] != "" {
		return ErrManaged
	}
	if other, ok, err := e.servedBy(ctx, container); err != nil {
		return err
	} else if ok {
		return fmt.Errorf("%w: it serves %s", ErrManaged, other)
	}
	run := ct.Run
	port := 0
	if len(hostPortsOf(run)) > 0 {
		port = envPort(det.Env, run.PortEnvName())
	} else if cp := containerPortOf(run); cp > 0 {
		port = hostPortIn(det, cp)
	}
	raw, _ := json.Marshal(stateDetail{Adopted: true, ID: det.ID})
	st := store.ServiceState{Ref: ref, Kind: "container", Version: det.Image, Container: container, HostPort: port, Detail: raw}
	// The proxy and the state move together, as for a deployment: a route to the service goes to the container at once.
	if err := e.switchTraffic(ctx, st); err != nil {
		return fmt.Errorf("record the container as the one that serves: %w", err)
	}
	e.log.Info("adopted a running container in place", "service", ref.String(), "container", container, "version", det.Image, "port", port)
	return nil
}

// suggestedPublish turns the published ports of the container into `run.publish` entries. A port the engine chose at
// random has no number to keep and is left out.
func suggestedPublish(det *docker.Detail, sug *AdoptSuggestion) []string {
	var out []string
	for _, p := range det.ConfiguredPorts {
		if p.PublicPort == 0 {
			sug.Warnings = append(sug.Warnings, fmt.Sprintf("port %d/%s is published on a port the engine chooses: left out", p.PrivatePort, p.Type))
			continue
		}
		spec := strconv.Itoa(int(p.PublicPort)) + ":" + strconv.Itoa(int(p.PrivatePort))
		switch {
		case p.IP == "" || p.IP == "0.0.0.0" || p.IP == "::":
		case strings.Contains(p.IP, ":"):
			spec = "[" + p.IP + "]:" + spec
		default:
			spec = p.IP + ":" + spec
		}
		if p.Type == "udp" {
			spec += "/udp"
		}
		out = append(out, spec)
	}
	return out
}

// suggestedVolumes turns the mounts of the container into `run.volumes` entries: a bind mount as it is, a named volume by
// its location on the disk. That keeps the data the container has, and the file is valid as it is: a project volume of the
// same name would be a new, empty one (and would have to be declared), which the suggestion says.
func suggestedVolumes(det *docker.Detail, sug *AdoptSuggestion) []string {
	var out []string
	for _, m := range det.Mounts {
		mode := ""
		if m.ReadOnly {
			mode = ":ro"
		}
		switch m.Type {
		case "bind":
			out = append(out, m.Source+":"+m.Destination+mode)
		case "volume":
			if m.Source == "" {
				sug.Warnings = append(sug.Warnings, fmt.Sprintf("the volume %q at %s has no location on the disk: it is not carried over", m.Name, m.Destination))
				continue
			}
			out = append(out, m.Source+":"+m.Destination+mode)
			sug.Warnings = append(sug.Warnings, fmt.Sprintf(
				"the volume %q is bound by its location on the disk (%s), so the service keeps its data; a project volume would be a new, empty one",
				m.Name, m.Source))
		default:
			sug.Warnings = append(sug.Warnings, fmt.Sprintf("the %s mount at %s is not carried over", m.Type, m.Destination))
		}
	}
	return out
}

// mapping builds a YAML mapping whose keys keep the order they are added in.
type mapping struct{ n *yaml.Node }

func newMapping() *mapping { return &mapping{n: &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}} }

func str(s string) *yaml.Node { return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: s} }

// addString appends a key with a string value.
func (m *mapping) addString(key, value string) { m.addNode(key, str(value)) }

// addList appends a key with a list of strings.
func (m *mapping) addList(key string, values []string) {
	seq := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
	for _, v := range values {
		seq.Content = append(seq.Content, str(v))
	}
	m.addNode(key, seq)
}

func (m *mapping) addNode(key string, value *yaml.Node) {
	m.n.Content = append(m.n.Content, str(key), value)
}
