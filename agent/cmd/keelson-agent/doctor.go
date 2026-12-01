package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/api"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// Where an installed agent keeps what doctor looks at when no flag says otherwise.
const (
	installedDeploySecret = "/etc/keelson/deploy-secret"
	installedRelay        = "/etc/keelson/relay.json"
)

type level int

const (
	levelOK level = iota
	levelWarn
	levelFail
)

// check is one line of the report: what was looked at, what was found and, when it is not fine, what to do.
type check struct {
	level  level
	name   string
	detail string
	fix    string
}

// doctorCmd looks at this machine the way the agent will find it and says what would stop it or hurt it: the engine, the
// configuration, the connections the projects use, the data directory and the disks, the deploy secret, Caddy, the
// privileges, and the way to the dashboard. It needs no running agent and changes nothing: it only reads, asks the engine
// and Caddy for information, and creates and removes one empty file in the data directory to prove it is writable. Exit
// status: 0 when nothing failed (warnings do not change it), 1 when something failed, 2 for a usage error.
func doctorCmd(ctx context.Context, args []string) error {
	fs, socket := newFlags("doctor")
	configDir := fs.String("config-dir", env("KEELSON_CONFIG_DIR", defaultConfigDir), "directory of the configuration: server.yaml and projects.d")
	dataDir := fs.String("data-dir", env("KEELSON_DATA_DIR", "/var/lib/keelson"), "directory of the agent's database and secrets")
	secretFile := fs.String("deploy-secret-file", env("KEELSON_DEPLOY_SECRET_FILE", ""), "file holding the deploy secret (default: /etc/keelson/deploy-secret when it exists)")
	relayFile := fs.String("relay-file", env("KEELSON_RELAY_FILE", ""), "relay.json of a server that connects out (default: /etc/keelson/relay.json when it exists)")
	if err := fs.Parse(args); err != nil {
		return &exitError{exitUsage, err}
	}
	if fs.NArg() != 0 {
		return &exitError{exitUsage, errors.New("usage: keelson-agent doctor [--config-dir DIR] [--data-dir DIR] [--deploy-secret-file FILE] [--relay-file FILE] [--docker-socket PATH]")}
	}
	if *secretFile == "" {
		if _, err := os.Stat(installedDeploySecret); err == nil {
			*secretFile = installedDeploySecret
		}
	}
	if *relayFile == "" {
		if _, err := os.Stat(installedRelay); err == nil {
			*relayFile = installedRelay
		}
	}
	return runDoctor(ctx, os.Stdout, doctorOptions{socket: *socket, configDir: *configDir, dataDir: *dataDir, secretFile: *secretFile, relayFile: *relayFile})
}

type doctorOptions struct {
	socket, configDir, dataDir, secretFile, relayFile string
}

func runDoctor(ctx context.Context, out io.Writer, o doctorOptions) error {
	var checks []check

	engine, info := checkDocker(ctx, o.socket)
	checks = append(checks, engine)

	conf, cfg := checkConfig(o.configDir)
	checks = append(checks, conf)
	if cfg != nil {
		checks = append(checks, checkConnections(cfg, o.dataDir)...)
		checks = append(checks, checkNotifications(cfg))
		checks = append(checks, checkPrivileges(cfg))
	}
	checks = append(checks, checkDeploySecret(o.secretFile))

	data, dataDisk := checkData(o.dataDir)
	checks = append(checks, data...)
	if dataDisk != nil {
		checks = append(checks, diskCheck("Disk of "+o.dataDir, dataDisk))
	}
	if info != nil && info.RootDir != "" {
		if d := sysinfo.Read("/proc", info.RootDir, "/").Disk; d != nil && (dataDisk == nil || d.Dev != dataDisk.Dev) {
			checks = append(checks, diskCheck("Disk of Docker ("+d.Path+")", d))
		}
	}
	if cfg != nil {
		if c, ok := checkCaddy(ctx, cfg); ok {
			checks = append(checks, c)
		}
	}
	if o.relayFile != "" {
		checks = append(checks, checkDashboard(ctx, o.relayFile))
	}

	var counts [3]int
	for _, c := range checks {
		counts[c.level]++
		tag := map[level]string{levelOK: "ok  ", levelWarn: "WARN", levelFail: "FAIL"}[c.level]
		fmt.Fprintf(out, "%s  %-28s %s\n", tag, c.name, c.detail)
		if c.fix != "" {
			fmt.Fprintf(out, "      %-28s -> %s\n", "", c.fix)
		}
	}
	fmt.Fprintf(out, "\n%d ok, %d warnings, %d failures\n", counts[levelOK], counts[levelWarn], counts[levelFail])
	if counts[levelFail] > 0 {
		return &exitError{code: exitRefused}
	}
	return nil
}

func checkDocker(ctx context.Context, socket string) (check, *docker.EngineInfo) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	c := docker.New(socket)
	if err := c.Ping(ctx); err != nil {
		return check{levelFail, "Docker engine", fmt.Sprintf("does not answer on %s: %v", socket, err),
			"start Docker, and run this as root or as an account in the docker group; --docker-socket names another socket"}, nil
	}
	info, err := c.Info(ctx)
	if err != nil {
		return check{levelFail, "Docker engine", fmt.Sprintf("answers on %s but its info cannot be read: %v", socket, err), ""}, nil
	}
	detail := fmt.Sprintf("%s on %s/%s, %d running of %d containers", info.Version, info.OSType, info.Arch, info.Running, info.Containers)
	if info.OSType != "" && info.OSType != "linux" {
		return check{levelWarn, "Docker engine", detail, "Keelson servers are Linux hosts: this engine runs " + info.OSType + " containers"}, info
	}
	return check{levelOK, "Docker engine", detail, ""}, info
}

// checkConfig loads the configuration as the agent does. It returns the configuration only when it is valid.
func checkConfig(dir string) (check, *model.Config) {
	l, err := loadConfigDir(dir)
	if err != nil {
		return check{levelFail, "Configuration", err.Error(), "check the path of --config-dir, and that this account can read it"}, nil
	}
	errs, warnings := counts(l.issues)
	if l.cfg == nil {
		var lines []string
		for _, is := range l.issues {
			if is.Severity != model.SeverityError {
				continue
			}
			if len(lines) == 3 {
				lines = append(lines, "...")
				break
			}
			where := l.fileOf(is)
			if is.Line > 0 {
				where += fmt.Sprintf(":%d", is.Line)
			}
			lines = append(lines, where+": "+is.Message)
		}
		return check{levelFail, "Configuration", fmt.Sprintf("%s: %s", plural(errs, "error"), strings.Join(lines, "; ")),
			"`keelson-agent config validate --config-dir " + dir + "` lists every problem; a running agent keeps the last good version"}, nil
	}
	detail := fmt.Sprintf("%s: %s, %s", dir, plural(len(l.cfg.Projects), "project"), plural(len(l.cfg.Instances()), "service instance"))
	if warnings > 0 {
		return check{levelWarn, "Configuration", detail + fmt.Sprintf(", %s", plural(warnings, "warning")), "`keelson-agent config validate --config-dir " + dir + "` lists them"}, l.cfg
	}
	return check{levelOK, "Configuration", detail, ""}, l.cfg
}

// checkConnections looks at every connection a file uses: the server file has to define it, and the agent has to hold the
// secret half the type requires, or the services that use it end blocked. It reads the files of the secret store and
// opens nothing.
func checkConnections(cfg *model.Config, dataDir string) []check {
	usage := secrets.Usage(cfg)
	names := make([]string, 0, len(usage))
	for n := range usage {
		names = append(names, n)
	}
	sort.Strings(names)
	var out []check
	for _, name := range names {
		users := usersOf(usage[name])
		def := cfg.Server.Connections[name]
		if def == nil {
			out = append(out, check{levelFail, "Connection " + name, "used by " + users + " and not defined in " + model.ServerFileName,
				"add it under connections: in " + model.ServerFileName + "; the services that use it stay blocked until then"})
			continue
		}
		typ, ok := model.ConnectionTypeByName(def.Type)
		needsSecret := ok && (typ.Free || slices.ContainsFunc(typ.Fields, func(f model.ConnField) bool { return f.Secret && f.Required }))
		if !needsSecret {
			continue
		}
		if _, err := os.Stat(filepath.Join(dataDir, "connections", filepath.FromSlash(name))); err != nil {
			out = append(out, check{levelWarn, "Connection " + name, "used by " + users + ": its secrets are not set on this server",
				"write them with PUT /v2/connections/" + name + " (the dashboard's Connections page); the services that use it stay blocked until then"})
		}
	}
	if len(out) == 0 {
		return []check{{levelOK, "Connections used", fmt.Sprintf("%d, all defined with their secrets", len(names)), ""}}
	}
	return out
}

func usersOf(refs []model.Ref) string {
	var parts []string
	for i, r := range refs {
		if i == 3 {
			parts = append(parts, fmt.Sprintf("%d more", len(refs)-3))
			break
		}
		parts = append(parts, r.String())
	}
	if len(parts) == 0 {
		return "this server"
	}
	return strings.Join(parts, ", ")
}

func unwrapPathError(err error) string {
	var pe *os.PathError
	if errors.As(err, &pe) {
		return pe.Err.Error()
	}
	return err.Error()
}

func checkNotifications(cfg *model.Config) check {
	if cfg.Server.Notifications == nil || len(cfg.Server.Notifications.Channels) == 0 {
		return check{levelWarn, "Notifications", "no channel configured: a failed deployment, a dead service or a full disk is only logged", "add notifications.channels to " + model.ServerFileName + " (Telegram, webhook, heartbeat), then `keelson-agent notify-test`"}
	}
	return check{levelOK, "Notifications", fmt.Sprintf("%s configured (`keelson-agent notify-test` sends a real message)", plural(len(cfg.Server.Notifications.Channels), "channel")), ""}
}

// checkPrivileges says what the agent can do on this machine: who it runs as, and which privileges the server file grants
// to the projects. Each of those that gives a project's files the host is a warning, so that it is a decision.
func checkPrivileges(cfg *model.Config) check {
	who := "an unknown account"
	if u, err := user.Current(); err == nil {
		who = fmt.Sprintf("%s (uid %s)", u.Username, u.Uid)
	}
	var granted []string
	if cfg.Server.Platform != nil {
		granted = slices.Clone(cfg.Server.Platform.Allow)
	}
	if len(granted) == 0 {
		return check{levelOK, "Privileges", "runs as " + who + "; projects are granted none of platform.allow", ""}
	}
	return check{levelWarn, "Privileges", fmt.Sprintf("runs as %s; platform.allow grants projects %s", who, strings.Join(granted, ", ")),
		"each of these gives the files of projects (and whoever can edit them) a way onto the host: keep the list to what the projects need"}
}

// checkDeploySecret checks the secret write requests are signed with: it has to be there, readable and long enough, or the
// agent does not start.
func checkDeploySecret(file string) check {
	if file == "" {
		if strings.TrimSpace(os.Getenv("KEELSON_DEPLOY_SECRET")) != "" {
			return check{levelOK, "Deploy secret", "set in KEELSON_DEPLOY_SECRET", ""}
		}
		return check{levelWarn, "Deploy secret", "no file given and none at " + installedDeploySecret, "pass --deploy-secret-file FILE (or set KEELSON_DEPLOY_SECRET) to check it; the agent does not start without one"}
	}
	fi, err := os.Stat(file)
	if err != nil {
		return check{levelFail, "Deploy secret", file + ": " + unwrapPathError(err), "create it, or fix --deploy-secret-file"}
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return check{levelFail, "Deploy secret", file + " cannot be read: " + unwrapPathError(err), "the agent's account must be able to read it"}
	}
	if n := len(strings.TrimSpace(string(b))); n < api.MinTokenLength {
		return check{levelFail, "Deploy secret", fmt.Sprintf("%s holds %d characters; at least %d are needed", file, n, api.MinTokenLength), "make a new one, for example `openssl rand -hex 32`, and give it to the dashboard"}
	}
	if fi.Mode().Perm()&0o007 != 0 {
		return check{levelWarn, "Deploy secret", fmt.Sprintf("%s is readable by every account (mode %04o)", file, fi.Mode().Perm()), "chmod 600 " + file + " (or 640 with the agent's group)"}
	}
	return check{levelOK, "Deploy secret", file + " is there and long enough", ""}
}

// checkData looks at the data directory and the database in it without changing the database. It returns the disk it is on.
func checkData(dir string) ([]check, *sysinfo.Disk) {
	fi, err := os.Stat(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return []check{{levelWarn, "Data directory", dir + " does not exist yet", "the agent creates it at its first start; --data-dir names another"}}, nil
		}
		return []check{{levelFail, "Data directory", err.Error(), ""}}, nil
	}
	if !fi.IsDir() {
		return []check{{levelFail, "Data directory", dir + " is not a directory", ""}}, nil
	}
	var out []check
	probe := filepath.Join(dir, fmt.Sprintf(".doctor-%d", os.Getpid()))
	if err := os.WriteFile(probe, nil, 0o600); err != nil {
		out = append(out, check{levelFail, "Data directory", dir + " is not writable: " + unwrapPathError(err), "the agent keeps its database, its secrets, the versions of its sites and its history there"})
	} else {
		os.Remove(probe)
		out = append(out, check{levelOK, "Data directory", dir + " is writable", ""})
	}
	db := filepath.Join(dir, "agent.db")
	if _, err := os.Stat(db); err == nil {
		v, err := store.ReadSchemaVersion(db)
		switch {
		case err != nil:
			out = append(out, check{levelFail, "Database", db + " cannot be read: " + err.Error(), "restore agent.db from its daily copy in the data directory"})
		case v > store.SchemaVersion():
			out = append(out, check{levelFail, "Database", fmt.Sprintf("%s has schema %d, written by a newer agent than this one (which has %d)", db, v, store.SchemaVersion()),
				"install the newer agent again, or put back the copy an upgrade made: agent.db.before-upgrade-from-v<N>"})
		case v < store.SchemaVersion():
			out = append(out, check{levelOK, "Database", fmt.Sprintf("schema %d, this agent migrates it to %d at its next start (after copying it)", v, store.SchemaVersion()), ""})
		default:
			out = append(out, check{levelOK, "Database", fmt.Sprintf("schema %d, current", v), ""})
		}
	}
	return out, sysinfo.Read("/proc", dir).Disk
}

// diskCheck: the agent fails signed requests with a full disk (507), and Docker stops pulling.
func diskCheck(name string, d *sysinfo.Disk) check {
	if d.Total == 0 {
		return check{levelOK, name, "size unknown", ""}
	}
	usedPct := 100 - float64(d.Free)*100/float64(d.Total)
	detail := fmt.Sprintf("%.0f%% used, %s free of %s", usedPct, human(d.Free), human(d.Total))
	switch {
	case d.Free < 200<<20 || usedPct >= 99:
		return check{levelFail, name, detail, "free space now: a full disk stops deployments and the agent's own requests"}
	case d.Free < 2<<30 || usedPct >= 90:
		return check{levelWarn, name, detail, "`docker system df` shows what Docker holds; old images are pruned after keep_images deployments"}
	}
	return check{levelOK, name, detail, ""}
}

// checkCaddy asks the admin API of the Caddy the agent drives. It is looked at when the server file has a proxy section;
// a missing Caddy is a failure when a service has a route (it is deployed through it), a warning otherwise.
func checkCaddy(ctx context.Context, cfg *model.Config) (check, bool) {
	if cfg.Server.Platform == nil || cfg.Server.Platform.Proxy == nil {
		return check{}, false
	}
	admin := cfg.Server.ProxyAdmin()
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(admin, "/")+"/config/", nil)
	resp, err := http.DefaultClient.Do(req)
	if err == nil {
		resp.Body.Close()
		if resp.StatusCode < 300 {
			return check{levelOK, "Caddy", "its admin API answers at " + admin, ""}, true
		}
		err = fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	level := levelWarn
	if routed(cfg) {
		level = levelFail // a service is deployed through it
	}
	return check{level, "Caddy", fmt.Sprintf("its admin API does not answer at %s: %v", admin, err), "start the Caddy dedicated to Keelson; services with routes are not served without it"}, true
}

// routed says a service of this server has a route.
func routed(cfg *model.Config) bool {
	for _, p := range cfg.Projects {
		for _, name := range p.EnvNames() {
			if env, _ := p.Effective(name); env != nil && len(env.Routes) > 0 {
				return true
			}
		}
	}
	return false
}

// checkDashboard reaches the dashboard a server that connects out is bound to, the one thing such a server cannot do without.
func checkDashboard(ctx context.Context, relayFile string) check {
	m, err := readMachine(relayFile)
	if err != nil {
		return check{levelFail, "Dashboard", err.Error(), ""}
	}
	base := strings.TrimRight(m.Dashboard, "/")
	if !strings.Contains(base, "://") {
		base = "https://" + base
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/health", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return check{levelFail, "Dashboard", fmt.Sprintf("%s cannot be reached: %v", base, err),
			"this server needs outbound HTTPS to it: check DNS, the firewall, and the clock (a wrong date fails TLS)"}
	}
	resp.Body.Close()
	if resp.StatusCode >= 500 {
		return check{levelWarn, "Dashboard", fmt.Sprintf("%s answers HTTP %d", base, resp.StatusCode), "the dashboard itself is failing: see its logs"}
	}
	return check{levelOK, "Dashboard", fmt.Sprintf("%s is reachable (HTTP %d)", base, resp.StatusCode), ""}
}
