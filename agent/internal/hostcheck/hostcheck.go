// Package hostcheck looks at the condition of the machine the agent runs on: what a person would check by connecting to it.
// It only reads. The agent runs as an unprivileged account, so what needs root is reported as unknown rather than guessed.
package hostcheck

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/hostexec"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// Run runs a command on the host and returns what it printed. It is hostexec.Run in production.
type Run func(ctx context.Context, argv ...string) (string, error)

// Checker works out the report and keeps it for TTL. The packages of the system are looked at apart, in the background (see
// Watch): that takes seconds.
type Checker struct {
	// Root is the filesystem to read: "/" on a machine, a folder in a test.
	Root string
	Run  Run
	Now  func() time.Time
	TTL  time.Duration
	// Containers lists the running containers with what the checks need; nil when there is no engine to ask.
	Containers func(ctx context.Context) ([]Container, error)

	mu   sync.Mutex
	at   time.Time
	last apitypes.HostHealth
	// system are the package checks of the last look (see Refresh), nil before the first one ended.
	system []apitypes.HostCheck
}

// New is a Checker for this machine. KEELSON_HOST_ROOT names another folder to read instead of "/" (scripts/capture-contract.sh
// points it at an empty one, so that what the agent reports is the same on every machine).
func New() *Checker {
	root := "/"
	if dir := os.Getenv("KEELSON_HOST_ROOT"); dir != "" {
		root = dir
	}
	return &Checker{Root: root, Run: runHost, Now: time.Now, TTL: 5 * time.Minute}
}

// The bounds of one command: a package manager that hangs or floods must not take the agent with it.
const (
	commandTimeout = 90 * time.Second
	maxOutput      = 1 << 20
)

var errTooMuch = errors.New("printed more than the agent reads")

func runHost(ctx context.Context, argv ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	var out strings.Builder
	truncated := false
	err := hostexec.Run(ctx, argv, "", []string{"LC_ALL=C"}, func(line string) {
		if truncated = truncated || out.Len()+len(line) >= maxOutput; !truncated {
			out.WriteString(line + "\n")
		}
	})
	if truncated {
		err = errTooMuch // a count made from a part of the output would be too low
	}
	return out.String(), err
}

// Report is the condition of the machine, from the cache when it is recent. host carries the disk and the memory.
func (c *Checker) Report(ctx context.Context, host sysinfo.Host) apitypes.HostHealth {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && c.Now().Sub(c.at) < c.TTL {
		return c.last
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ssh, sshErr := c.sshSettings()
	listeners, listenErr := c.listeners()
	ufw := c.ufwState()
	var containers []Container
	var containerErr error
	if c.Containers == nil {
		containerErr = errNoEngine
	} else {
		containers, containerErr = c.Containers(ctx)
	}
	e := exposure{listeners: listeners, listenErr: listenErr, containers: containers, containerErr: containerErr, ufw: ufw, sshPorts: ssh.ports}
	checks := []apitypes.HostCheck{e.dockerPorts(), e.openServices(), e.amplification(), e.openPorts(), containerEscape(containers, containerErr)}
	system := c.system
	if system == nil {
		system = notLooked()
	}
	checks = append(checks, system...)
	checks = append(checks, sshCheck(ssh, sshErr), firewallCheck(ufw, e.publicBeyondWeb()))
	checks = append(checks, diskCheck(host.Disk), memoryCheck(host.Memory))
	c.at = c.Now()
	c.last = apitypes.HostHealth{CheckedAt: c.at.UTC(), Checks: checks}
	return c.last
}

var errNoEngine = errors.New("no container engine to ask")

func (c *Checker) path(p string) string { return filepath.Join(c.Root, p) }

func (c *Checker) read(p string) (string, bool, error) {
	b, err := os.ReadFile(c.path(p))
	if os.IsNotExist(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	return string(b), true, nil
}

var categories = map[string]apitypes.HostCheckCategory{
	"docker-ports": apitypes.HostCategoryExposure, "open-services": apitypes.HostCategoryExposure,
	"amplification": apitypes.HostCategoryExposure, "open-ports": apitypes.HostCategoryExposure,
	"container-escape": apitypes.HostCategoryContainers,
	"disk":             apitypes.HostCategoryResources, "memory": apitypes.HostCategoryResources,
}

func check(id, title string, st apitypes.HostCheckStatus, detail, fix string) apitypes.HostCheck {
	cat, ok := categories[id]
	if !ok {
		cat = apitypes.HostCategorySystem
	}
	return apitypes.HostCheck{ID: id, Category: cat, Title: title, Status: st, Detail: detail, Fix: fix}
}

func gib(n uint64) string { return fmt.Sprintf("%.1f GiB", float64(n)/(1<<30)) }

func diskCheck(d *sysinfo.Disk) apitypes.HostCheck {
	const title = "Disk space"
	if d == nil || d.Total == 0 {
		return check("disk", title, apitypes.HostCheckUnknown, "The agent could not measure the disk.", "")
	}
	used := int(100 * float64(d.Total-min(d.Free, d.Total)) / float64(d.Total))
	detail := fmt.Sprintf("%d%% of %s used (%s free).", used, gib(d.Total), gib(d.Free))
	fix := "Remove unused images and build cache, or add disk."
	switch {
	case used >= 95:
		return check("disk", title, apitypes.HostCheckCritical, detail, fix)
	case used >= 85:
		return check("disk", title, apitypes.HostCheckWarn, detail, fix)
	}
	return check("disk", title, apitypes.HostCheckOK, detail, "")
}

func memoryCheck(m *sysinfo.Memory) apitypes.HostCheck {
	const title = "Memory"
	if m == nil || m.Total == 0 {
		return check("memory", title, apitypes.HostCheckUnknown, "The agent could not read the memory.", "")
	}
	free := int(100 * float64(m.Available) / float64(m.Total))
	detail := fmt.Sprintf("%s available of %s (%d%%).", gib(m.Available), gib(m.Total), free)
	fix := "Lower the memory of a service, stop one that is not needed, or add memory."
	switch {
	case free < 5:
		return check("memory", title, apitypes.HostCheckCritical, detail, fix)
	case free < 15:
		return check("memory", title, apitypes.HostCheckWarn, detail, fix)
	}
	return check("memory", title, apitypes.HostCheckOK, detail, "")
}

// sshConfig is what the checks read of sshd's settings: the first value of each keyword, as sshd keeps it, and its ports.
type sshConfig struct {
	values map[string]string
	ports  []uint16
	// unreadable: an included file could not be opened (a drop-in kept 0600 by its owner, which the unprivileged agent may not
	// read), so a keyword it sets before the rest is not known, and the answer says so instead of guessing.
	unreadable bool
}

// sshSettings reads sshd_config and what it includes: sshd keeps the first value it meets of a keyword (every Port line
// counts), and stops reading the global part of a file at its first Match block.
func (c *Checker) sshSettings() (sshConfig, error) {
	got := sshConfig{values: map[string]string{}}
	var walk func(rel string, depth int) error
	walk = func(rel string, depth int) error {
		text, ok, err := c.read(rel)
		if err != nil {
			if depth > 0 {
				got.unreadable = true
				return nil
			}
			return err
		}
		if !ok {
			if depth == 0 {
				return os.ErrNotExist
			}
			return nil
		}
		for _, line := range strings.Split(text, "\n") {
			f := strings.Fields(strings.SplitN(line, "#", 2)[0])
			if len(f) < 2 {
				continue
			}
			key := strings.ToLower(f[0])
			switch key {
			case "match":
				return nil
			case "include":
				if depth > 3 {
					continue
				}
				for _, pat := range f[1:] {
					if !filepath.IsAbs(pat) {
						pat = filepath.Join("/etc/ssh", pat)
					}
					files, _ := filepath.Glob(c.path(pat))
					sort.Strings(files)
					for _, file := range files {
						r, _ := filepath.Rel(c.Root, file)
						if err := walk(r, depth+1); err != nil {
							return err
						}
					}
				}
			case "port":
				if p, err := strconv.ParseUint(f[1], 10, 16); err == nil {
					got.ports = append(got.ports, uint16(p))
				}
			case "permitrootlogin", "passwordauthentication":
				if _, seen := got.values[key]; !seen {
					got.values[key] = strings.ToLower(f[1])
				}
			}
		}
		return nil
	}
	err := walk("etc/ssh/sshd_config", 0)
	if len(got.ports) == 0 {
		got.ports = []uint16{22}
	}
	return got, err
}

// sshCheck is about what matters: root reachable with a password. Passwords for other accounts are said, not counted.
func sshCheck(cfg sshConfig, err error) apitypes.HostCheck {
	const title = "SSH sign-in"
	if err != nil {
		why := "The agent cannot read the sshd settings."
		if os.IsNotExist(err) {
			why = "No sshd configuration found: no SSH server here, or one this check does not know."
		}
		return check("ssh", title, apitypes.HostCheckUnknown, why, "")
	}
	root, rootSet := cfg.values["permitrootlogin"]
	if !rootSet {
		root = "prohibit-password"
	}
	pw, pwSet := cfg.values["passwordauthentication"]
	password := pw != "no"
	// A file the agent may not read can hold the value that wins (sshd keeps the first one it meets): what was not found
	// before it is not known. A value found in a file read earlier stands, whatever comes after.
	if cfg.unreadable && (!rootSet || !pwSet) {
		switch {
		case rootSet && root != "yes":
			return check("ssh", title, apitypes.HostCheckOK, "root cannot sign in with a password (PermitRootLogin "+root+"). Another sshd file is not readable by the agent, so the setting for other accounts is not known.", "")
		case rootSet && pwSet && password:
			// root with a password is the one that counts, and both are known
		default:
			return check("ssh", title, apitypes.HostCheckUnknown, "A file of the sshd configuration is not readable by the agent (it runs without root), and it can set how root signs in.", "")
		}
	}
	switch {
	case root == "yes" && password:
		return check("ssh", title, apitypes.HostCheckWarn, "root can sign in with a password: one guessed or leaked password is the whole machine.",
			"Set `PermitRootLogin prohibit-password` in sshd_config, and `PasswordAuthentication no` once your key works.")
	case password:
		return check("ssh", title, apitypes.HostCheckInfo, "Passwords are accepted for accounts other than root (PermitRootLogin "+root+").",
			"`PasswordAuthentication no` once every account signs in with a key.")
	}
	return check("ssh", title, apitypes.HostCheckOK, "Keys only (PermitRootLogin "+root+").", "")
}

// ufwStatus is what the agent can read of ufw: on, off, or nothing to read (another firewall, or none).
type ufwStatus int

const (
	ufwUnknown ufwStatus = iota
	ufwOff
	ufwOn
)

func (c *Checker) ufwState() ufwStatus {
	conf, ok, err := c.read("etc/ufw/ufw.conf")
	switch {
	case err != nil || !ok:
		return ufwUnknown
	case regexp.MustCompile(`(?mi)^\s*ENABLED\s*=\s*yes`).MatchString(conf):
		return ufwOn
	}
	return ufwOff
}

// firewallCheck weighs the firewall by what it would protect: off with nothing listening but SSH and the web is harmless.
func firewallCheck(ufw ufwStatus, exposed []string) apitypes.HostCheck {
	const title = "Firewall"
	switch ufw {
	case ufwOn:
		return check("firewall", title, apitypes.HostCheckOK, "ufw is on (its rules are only readable by root). Ports published by Docker are not behind it: see above.", "")
	case ufwOff:
		if len(exposed) > 0 {
			return check("firewall", title, apitypes.HostCheckWarn, "ufw is installed but off, and more than SSH and the web listen on public addresses: "+strings.Join(exposed, ", ")+".",
				"Allow SSH, 80 and 443, then `ufw enable`; or block the rest at your provider's firewall.")
		}
		return check("firewall", title, apitypes.HostCheckInfo, "ufw is off, but nothing listens on a public address apart from SSH and the web.", "")
	}
	return check("firewall", title, apitypes.HostCheckUnknown, "No ufw here. Keelson cannot see nftables, iptables or your provider's firewall: the checks above say what listens.", "")
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}
