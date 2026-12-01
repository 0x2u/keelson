package deploy

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// volumeName is the Docker volume of a volume the project declares: keelson-<project>-<env>-<name>.
func volumeName(ref model.Ref, name string) string {
	return "keelson-" + ref.Project + "-" + ref.Env + "-" + name
}

// bindsOf turns the volumes of a service into Docker binds: a declared volume name becomes the project's volume, an
// absolute path is a bind mount of the host as it is.
func bindsOf(ref model.Ref, volumes []string) []string {
	out := make([]string, 0, len(volumes))
	for _, v := range volumes {
		src, rest, _ := strings.Cut(v, ":")
		if !strings.HasPrefix(src, "/") {
			src = volumeName(ref, src)
		}
		out = append(out, src+":"+rest)
	}
	return out
}

// parsePublish reads "[hostip:]hostport:containerport[/proto]".
func parsePublish(s string) (docker.PortBinding, error) {
	spec, proto, _ := strings.Cut(s, "/")
	if proto == "" {
		proto = "tcp"
	}
	if proto != "tcp" && proto != "udp" {
		return docker.PortBinding{}, fmt.Errorf("publish %q: protocol must be tcp or udp", s)
	}
	parts := strings.Split(spec, ":")
	var b docker.PortBinding
	switch len(parts) {
	case 2:
		b = docker.PortBinding{HostPort: parts[0], ContainerPort: parts[1]}
	case 3:
		b = docker.PortBinding{HostIP: parts[0], HostPort: parts[1], ContainerPort: parts[2]}
	default:
		return b, fmt.Errorf("publish %q must be [hostip:]hostport:containerport[/proto]", s)
	}
	for _, p := range []string{b.HostPort, b.ContainerPort} {
		if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
			return b, fmt.Errorf("publish %q: %q is not a valid port number", s, p)
		}
	}
	b.Proto = proto
	return b, nil
}

// containerSpec describes the container of a run. name is what the container is called; the port the service listens on
// on the host is chosen by the caller (hostPort, for a service on the host network) or by the engine (a random loopback
// port).
func (c *containerActivator) containerSpec(r *Run, name string, hostPort int) (docker.ContainerSpec, error) {
	ct := r.Container()
	run := ct.Run
	var extra []string
	if len(hostPortsOf(run)) > 0 && hostPort > 0 {
		extra = append(extra, run.PortEnvName()+"="+strconv.Itoa(hostPort))
	}
	labels := map[string]string{}
	if ct.Docker != nil {
		for k, v := range ct.Docker.Labels {
			labels[k] = v
		}
	}
	for k, v := range r.Ref.Labels(model.RoleService) { // the agent's own labels win: they are the identity
		labels[k] = v
	}
	labels[model.LabelDeployment] = r.ID

	spec := docker.ContainerSpec{
		Name:          name,
		Image:         r.Version,
		Env:           r.Inputs.Environ(extra...),
		Labels:        labels,
		RestartPolicy: run.RestartPolicy(),
		StopTimeout:   int(run.Stop().Seconds()),
	}
	if run != nil {
		spec.Cmd, spec.Entrypoint, spec.NetworkMode = run.Command, run.Entrypoint, run.Network
		spec.Binds = bindsOf(r.Ref, run.Volumes)
		if rs := run.Resources; rs != nil {
			if rs.Memory != nil {
				spec.Memory = rs.Memory.Bytes()
			}
			if rs.CPUs != nil {
				spec.NanoCPUs = int64(*rs.CPUs * 1e9)
			}
		}
	}
	ls := run.LogSettings()
	spec.LogDriver, spec.LogMaxSize, spec.LogMaxFile = ls.Driver, ls.MaxSize.DockerString(), ls.MaxFile
	if network := c.databaseNetwork(r.Instance, false); network != "" && spec.NetworkMode != network {
		spec.ExtraNetworks = []string{network}
	}
	if err := c.publishPorts(r, &spec); err != nil {
		return spec, err
	}
	if err := c.dockerOptions(r.Instance, &spec); err != nil {
		return spec, err
	}
	return spec, nil
}

// hostPortsOf are the two host ports a service on the host network alternates between.
func hostPortsOf(run *model.Run) []int {
	if run == nil {
		return nil
	}
	return run.Port.Host
}

// publishPorts says which ports of the container are reachable from the host: the service's port on a random loopback
// port (the proxy sends the visitors there), the port a health probe asks on, and the fixed ports `publish` maps. On
// the host network nothing is published: the service listens on the host itself.
func (c *containerActivator) publishPorts(r *Run, spec *docker.ContainerSpec) error {
	run := r.Container().Run
	if run == nil || run.Network == "host" {
		return nil
	}
	for _, p := range run.Publish {
		b, err := parsePublish(p)
		if err != nil {
			return err
		}
		spec.Ports = append(spec.Ports, b)
	}
	if port := run.Port.Container; port > 0 {
		spec.Ports = append(spec.Ports, docker.PortBinding{HostIP: "127.0.0.1", ContainerPort: strconv.Itoa(port), Proto: "tcp"})
	}
	if p := run.HealthSpec().Probe(); (p.Kind == model.ProbeHTTP || p.Kind == model.ProbeTCP) && p.Port > 0 && p.Port != run.Port.Container {
		spec.Ports = append(spec.Ports, docker.PortBinding{HostIP: "127.0.0.1", ContainerPort: strconv.Itoa(p.Port), Proto: "tcp"})
	}
	return nil
}

// dockerOptions adds the options of the `docker:` block. The privileges a server grants only through platform.allow are
// checked again here: the file was checked at load, and a deployment is the last place a container could be made.
func (c *containerActivator) dockerOptions(in Instance, spec *docker.ContainerSpec) error {
	d := in.Container().Docker
	if d == nil {
		return nil
	}
	srv := in.Server
	switch {
	case d.Privileged && !srv.Allows(model.AllowDockerPrivilege):
		return fmt.Errorf("docker.privileged needs platform.allow: [%s]", model.AllowDockerPrivilege)
	case (d.PID == "host" || d.IPC == "host") && !srv.Allows(model.AllowDockerHostNS):
		return fmt.Errorf("docker pid or ipc host needs platform.allow: [%s]", model.AllowDockerHostNS)
	}
	for _, v := range spec.Binds {
		src, _, _ := strings.Cut(v, ":")
		if src == "/" || (strings.HasSuffix(src, "docker.sock") && !srv.Allows(model.AllowDockerSocket)) {
			return fmt.Errorf("volume %s needs platform.allow: [%s] (and a bind on / is never allowed)", v, model.AllowDockerSocket)
		}
	}
	spec.User, spec.CapAdd, spec.CapDrop = d.User, d.CapAdd, d.CapDrop
	spec.ExtraHosts, spec.DNS, spec.Sysctls = d.ExtraHosts, d.DNS, d.Sysctls
	spec.Init, spec.ReadOnly = d.Init, d.ReadOnly
	spec.Privileged, spec.PidMode, spec.IpcMode = d.Privileged, d.PID, d.IPC
	if d.ShmSize != nil {
		spec.ShmSize = d.ShmSize.Bytes()
	}
	for _, dev := range d.Devices {
		spec.Devices = append(spec.Devices, parseDevice(dev))
	}
	for name, v := range d.Ulimits {
		u, err := parseUlimit(name, v)
		if err != nil {
			return err
		}
		spec.Ulimits = append(spec.Ulimits, u)
	}
	for _, t := range d.Tmpfs {
		path, opts, _ := strings.Cut(t, ":")
		if spec.Tmpfs == nil {
			spec.Tmpfs = map[string]string{}
		}
		spec.Tmpfs[path] = opts
	}
	return nil
}

// parseDevice reads "host[:container[:permissions]]".
func parseDevice(s string) docker.Device {
	parts := strings.SplitN(s, ":", 3)
	d := docker.Device{PathOnHost: parts[0]}
	if len(parts) > 1 {
		d.PathInContainer = parts[1]
	}
	if len(parts) > 2 {
		d.CgroupPermissions = parts[2]
	}
	return d
}

// parseUlimit reads "soft" or "soft:hard" (the hard limit is the soft one when left out).
func parseUlimit(name, v string) (docker.Ulimit, error) {
	soft, hard, hasHard := strings.Cut(v, ":")
	s, err := strconv.ParseInt(soft, 10, 64)
	if err != nil {
		return docker.Ulimit{}, fmt.Errorf("ulimit %s: %q is not a number", name, soft)
	}
	h := s
	if hasHard {
		if h, err = strconv.ParseInt(hard, 10, 64); err != nil {
			return docker.Ulimit{}, fmt.Errorf("ulimit %s: %q is not a number", name, hard)
		}
	}
	return docker.Ulimit{Name: name, Soft: s, Hard: h}, nil
}
