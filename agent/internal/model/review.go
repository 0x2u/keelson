package model

import (
	"fmt"
	"slices"
	"strings"
)

// ReviewRule names one thing a review looks at.
type ReviewRule string

const (
	ReviewOpenPort      ReviewRule = "open-port"
	ReviewHostAccess    ReviewRule = "host-access"
	ReviewNoHealth      ReviewRule = "no-health"
	ReviewNoMemoryLimit ReviewRule = "no-memory-limit"
	ReviewNoBackup      ReviewRule = "no-backup"
	ReviewBackupHere    ReviewRule = "backup-on-this-server"
	ReviewVolumeUnsaved ReviewRule = "volume-not-backed-up"
	ReviewNobodyTold    ReviewRule = "nobody-told"
	ReviewSharedNetwork ReviewRule = "shared-network"
	ReviewUnrehearsed   ReviewRule = "migration-not-rehearsed"
)

// ReviewSeverity is how much a ReviewItem matters.
type ReviewSeverity string

const (
	// ReviewWarning is what can lose data, opens the server or goes unseen.
	ReviewWarning ReviewSeverity = "warning"
	ReviewInfo    ReviewSeverity = "info"
)

// ReviewItem is something the file of a project allows and that production usually does not want. Unlike an Issue it is
// never wrong: the file is in force as it is.
type ReviewItem struct {
	Rule     ReviewRule     `json:"rule"`
	Severity ReviewSeverity `json:"severity"`
	// Service is empty for what is about the whole project. Envs are the environments it is so in.
	Service string   `json:"service,omitempty"`
	Envs    []string `json:"envs"`
	Title   string   `json:"title"`
	// Detail says what may happen, Fix what to write in the file.
	Detail string `json:"detail"`
	Fix    string `json:"fix"`
}

// Review says what is missing or risky in the way a project of this server runs, the warnings first. Only what is enabled
// is looked at, and not the previews. Data that is not saved counts in production alone, or in every environment of a
// project that has none of that name.
func (c *Config) Review(p *Project) []ReviewItem {
	var out []ReviewItem
	add := func(rule ReviewRule, severity ReviewSeverity, service, env, title, detail, fix string) {
		i := slices.IndexFunc(out, func(r ReviewItem) bool { return r.Rule == rule && r.Service == service && r.Detail == detail })
		if i < 0 {
			i = len(out)
			out = append(out, ReviewItem{Rule: rule, Severity: severity, Service: service, Envs: []string{}, Title: title, Detail: detail, Fix: fix})
		}
		if env != "" && !slices.Contains(out[i].Envs, env) {
			out[i].Envs = append(out[i].Envs, env)
		}
	}
	names := p.EnvNames()
	runs, shares := false, false
	for _, name := range names {
		env, _ := p.Effective(name)
		if env == nil || env.Generated || !p.IsEnabled() {
			continue
		}
		keeps := name == EnvProduction || !slices.Contains(names, EnvProduction)
		insts := slices.DeleteFunc(c.EnvInstances(p, env), func(in Instance) bool { return !in.Enabled() })
		saved := map[string]bool{}
		for _, in := range insts {
			if db, _ := in.Service.Spec.(*Database); db != nil && db.Volume != "" {
				saved[db.Volume] = true // without backups, it is the database that is told of
			}
		}
		for _, in := range insts {
			runs = true
			report := func(rule ReviewRule, severity ReviewSeverity, title, detail, fix string) {
				add(rule, severity, in.Ref.Service, name, title, detail, fix)
			}
			switch sp := in.Service.Spec.(type) {
			case *Container:
				shares = shares || sp.Run == nil || sp.Run.Network == ""
				reviewContainer(sp, report)
				if st := unrehearsed(env, in, sp); st != "" {
					report(ReviewUnrehearsed, ReviewInfo, "The migration is not tried first", fmt.Sprintf("The step %s runs on the database at once: one that fails half way leaves it between two versions.", st),
						"Add rehearse: true to the step. Each deployment then runs it on a copy of the database first, and stops there if it fails.")
				}
				if !keeps || sp.Run == nil {
					continue
				}
				for _, vol := range sp.Run.Volumes {
					if src, _, _ := strings.Cut(vol, ":"); ValidName(src) && !saved[src] {
						report(ReviewVolumeUnsaved, ReviewInfo, "A volume is not backed up", fmt.Sprintf("What the service writes in the volume %s is nowhere else: it is lost with the disk.", src),
							fmt.Sprintf("Add a database service with engine: volume, volume: %s and backups, unless it only holds a cache.", src))
					}
				}
			case *Database:
				if keeps {
					reviewDatabase(sp, report)
				}
			}
		}
	}
	// Said when the file is silent: network: shared is an answer. A project alone on its server has no neighbour here.
	if shares && p.Network == "" && len(c.Projects) > 1 {
		add(ReviewSharedNetwork, ReviewWarning, "", "", "The project shares its network with the others", "Its containers and those of the server's other projects reach each other: whoever takes one over can talk to all of them, on every port they listen on.",
			"Add network: private, then deploy the services again. Keep network: shared if containers of another project must reach this one without a route.")
	}
	if runs && c.nobodyTold(p) {
		add(ReviewNobodyTold, ReviewWarning, "", "", "Nobody is told when it breaks", "Neither the project nor the server has a notification channel: a failed deployment or a service that is down shows only to who looks.",
			"Add a channel in the server's notifications, or notifications.channels in this file.")
	}
	slices.SortStableFunc(out, func(a, b ReviewItem) int {
		rank := func(r ReviewItem) int {
			if r.Severity == ReviewWarning {
				return 0
			}
			return 1
		}
		return rank(a) - rank(b)
	})
	return out
}

// unrehearsed is the first command a service runs on its managed PostgreSQL before it is activated without having said
// whether it is rehearsed, "" when there is none.
func unrehearsed(env *Env, in Instance, ct *Container) string {
	managed := slices.ContainsFunc(slices.Concat(env.Uses, in.Service.Common().Uses), func(u Use) bool {
		s := env.Services[u.Database]
		if u.Database == "" || s == nil {
			return false
		}
		db, _ := s.Spec.(*Database)
		return db != nil && db.Managed
	})
	if !managed {
		return ""
	}
	for _, st := range ct.BeforeActivate {
		if st.Run != nil && st.Run.Image.Build == "" && st.Rehearse == nil {
			return st.Name
		}
	}
	return ""
}

func (c *Config) nobodyTold(p *Project) bool {
	if p.Notifications != nil && p.Notifications.Channels != nil {
		return len(p.Notifications.Channels) == 0
	}
	return c.Server == nil || c.Server.Notifications == nil || len(c.Server.Notifications.Channels) == 0
}

func reviewContainer(ct *Container, report func(rule ReviewRule, severity ReviewSeverity, title, detail, fix string)) {
	run := ct.Run
	if run == nil {
		run = &Run{}
	}
	for _, pub := range run.Publish {
		if publishedToAll(pub) {
			report(ReviewOpenPort, ReviewWarning, "A port is open to everyone", fmt.Sprintf("The port %s is published on every address of the server: it is reached without the proxy, so without HTTPS or access rules, and Docker opens it past ufw.", pub),
				fmt.Sprintf("Use a route, or publish it on this machine only: 127.0.0.1:%s.", lastParts(pub)))
		}
	}
	var reach []string
	for _, vol := range run.Volumes {
		if src, _, _ := strings.Cut(vol, ":"); strings.HasSuffix(src, "docker.sock") {
			reach = append(reach, "the Docker socket")
		}
	}
	if d := ct.Docker; d != nil {
		if d.Privileged {
			reach = append(reach, "docker.privileged")
		}
		if d.PID == "host" || d.IPC == "host" {
			reach = append(reach, "the processes of the host")
		}
	}
	if run.Network == "host" {
		reach = append(reach, "the network of the host")
	}
	if len(reach) > 0 {
		report(ReviewHostAccess, ReviewWarning, "The container reaches the host", "It has "+strings.Join(reach, " and ")+": whoever takes the container over may take the server, or what listens only on it.",
			"Remove it unless the program cannot work without.")
	}
	switch run.HealthSpec().Probe().Kind {
	case ProbeNone, ProbeAuto:
		fix := "Add run.health.path with a page that answers 200 when the service works."
		if run.Port.IsZero() {
			fix = "Add run.health.exec with a command that succeeds when the program works."
		}
		report(ReviewNoHealth, ReviewInfo, "No health check", "A new version counts as good once it stays up, whatever it answers, and one that hangs is not noticed. An image with its own HEALTHCHECK is the exception.", fix)
	}
	if run.Resources == nil || run.Resources.Memory == nil {
		report(ReviewNoMemoryLimit, ReviewInfo, "No memory limit", "A leak takes the memory of the whole server, and the kernel may then stop another service.",
			"Add run.resources.memory, above what the service uses at its busiest.")
	}
}

func reviewDatabase(db *Database, report func(rule ReviewRule, severity ReviewSeverity, title, detail, fix string)) {
	b := db.Backups
	switch {
	case b == nil:
		report(ReviewNoBackup, ReviewWarning, "The database is not backed up", "Its data is nowhere else.", "Add backups with a schedule.")
	case b.Paused:
		report(ReviewNoBackup, ReviewWarning, "The backups are paused", "Nothing is saved until backups.paused is removed.", "Remove backups.paused.")
	case !slices.ContainsFunc(b.Destinations, func(d Destination) bool { return d.Connection != "" }):
		report(ReviewBackupHere, ReviewWarning, "The backups stay on this server", "They are on the disk they protect against losing.", "Add an s3 connection to backups.destinations, or to platform.backups for every database.")
	}
}

// publishedToAll says a published port ("8080:80", "0.0.0.0:8080:80", "[::]:8080:80") is not bound to one address.
func publishedToAll(pub string) bool {
	host := strings.TrimSuffix(pub, lastParts(pub))
	host = strings.Trim(strings.TrimSuffix(host, ":"), "[]")
	return host == "" || host == "0.0.0.0" || host == "::"
}

// lastParts is a published port without its address: "8080:80".
func lastParts(pub string) string {
	i := strings.LastIndexByte(pub, ':')
	if i < 0 {
		return pub
	}
	return pub[strings.LastIndexByte(pub[:i], ':')+1:]
}
