// Package hostcheck looks at the condition of the machine the agent runs on: what a person would check by connecting to it.
// It only reads. The agent runs as an unprivileged account, so what needs root is reported as unknown rather than guessed.
package hostcheck

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/hostexec"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// Run runs a command on the host and returns what it printed. It is hostexec.Run in production.
type Run func(ctx context.Context, argv ...string) (string, error)

// Checker works out the report and keeps it for TTL: looking for operating system updates takes seconds.
type Checker struct {
	// Root is the filesystem to read: "/" on a machine, a folder in a test.
	Root string
	Run  Run
	Now  func() time.Time
	TTL  time.Duration

	mu   sync.Mutex
	at   time.Time
	last apitypes.HostHealth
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

func runHost(ctx context.Context, argv ...string) (string, error) {
	var out strings.Builder
	err := hostexec.Run(ctx, argv, "", []string{"LC_ALL=C"}, func(line string) { out.WriteString(line + "\n") })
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
	checks := []apitypes.HostCheck{diskCheck(host.Disk), memoryCheck(host.Memory), c.reboot()}
	checks = append(checks, c.updates(ctx)...)
	checks = append(checks, c.ssh()...)
	checks = append(checks, c.firewall())
	c.at = c.Now()
	c.last = apitypes.HostHealth{CheckedAt: c.at.UTC(), Checks: checks}
	return c.last
}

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

func check(id, title string, st apitypes.HostCheckStatus, detail, fix string) apitypes.HostCheck {
	return apitypes.HostCheck{ID: id, Title: title, Status: st, Detail: detail, Fix: fix}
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

func (c *Checker) reboot() apitypes.HostCheck {
	const title = "Restart needed"
	if _, ok, _ := c.read("var/run/reboot-required"); !ok {
		if _, ok, _ := c.read("run/reboot-required"); !ok {
			return check("reboot", title, apitypes.HostCheckOK, "No update is waiting for a restart.", "")
		}
	}
	detail := "An update is waiting for a restart of the machine."
	if pkgs, ok, _ := c.read("var/run/reboot-required.pkgs"); ok {
		if names := strings.Fields(pkgs); len(names) > 0 {
			sort.Strings(names)
			detail += " Packages: " + strings.Join(names[:min(len(names), 5)], ", ") + "."
		}
	}
	return check("reboot", title, apitypes.HostCheckWarn, detail, "Restart the machine in a quiet moment: services with a restart policy come back by themselves.")
}

var instLine = regexp.MustCompile(`^Inst (\S+) .*\(([^)]*)\)`)

// updates counts the packages a simulated upgrade would install, and the ones that come from a security archive.
func (c *Checker) updates(ctx context.Context) []apitypes.HostCheck {
	const title = "Operating system updates"
	if _, ok, _ := c.read("var/lib/dpkg/status"); !ok {
		return []apitypes.HostCheck{check("updates", title, apitypes.HostCheckUnknown, "Not a Debian or Ubuntu system: Keelson only knows apt.", "")}
	}
	out, err := c.Run(ctx, "apt-get", "-s", "-o", "Debug::NoLocking=true", "upgrade")
	if err != nil && out == "" {
		return []apitypes.HostCheck{check("updates", title, apitypes.HostCheckUnknown, "apt-get could not be run: "+err.Error()+".", "")}
	}
	total, security := 0, 0
	for _, line := range strings.Split(out, "\n") {
		m := instLine.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		total++
		if strings.Contains(strings.ToLower(m[2]), "security") {
			security++
		}
	}
	res := []apitypes.HostCheck{}
	switch {
	case security > 0:
		res = append(res, check("updates", title, apitypes.HostCheckWarn, fmt.Sprintf("%d package updates are waiting, %d of them security updates (as of the last `apt update`).", total, security),
			"Run `apt-get update && apt-get upgrade` on the machine."))
	case total > 0:
		res = append(res, check("updates", title, apitypes.HostCheckOK, fmt.Sprintf("%d package updates are waiting, none of them security updates (as of the last `apt update`).", total), ""))
	default:
		res = append(res, check("updates", title, apitypes.HostCheckOK, "No package update is waiting (as of the last `apt update`).", ""))
	}
	const auto = "Automatic security updates"
	conf, ok, err := c.read("etc/apt/apt.conf.d/20auto-upgrades")
	switch {
	case err != nil:
		res = append(res, check("auto-updates", auto, apitypes.HostCheckUnknown, "The agent may not read the apt configuration.", ""))
	case ok && regexp.MustCompile(`(?m)^\s*APT::Periodic::Unattended-Upgrade\s+"1"`).MatchString(conf):
		res = append(res, check("auto-updates", auto, apitypes.HostCheckOK, "unattended-upgrades is switched on.", ""))
	default:
		res = append(res, check("auto-updates", auto, apitypes.HostCheckWarn, "Security updates are not installed by themselves.",
			"Install `unattended-upgrades` and run `dpkg-reconfigure -plow unattended-upgrades`."))
	}
	return res
}

// sshSettings reads the keywords the checks need from sshd_config and what it includes: sshd keeps the first value it
// meets, and stops reading the global part of a file at its first Match block.
func (c *Checker) sshSettings() (map[string]string, error) {
	got := map[string]string{}
	var walk func(rel string, depth int) error
	walk = func(rel string, depth int) error {
		text, ok, err := c.read(rel)
		if err != nil {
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
			case "permitrootlogin", "passwordauthentication":
				if _, seen := got[key]; !seen {
					got[key] = strings.ToLower(f[1])
				}
			}
		}
		return nil
	}
	err := walk("etc/ssh/sshd_config", 0)
	return got, err
}

func (c *Checker) ssh() []apitypes.HostCheck {
	const root, pass = "Root login over SSH", "Password login over SSH"
	set, err := c.sshSettings()
	if err != nil {
		why := "The agent cannot read the sshd settings."
		if os.IsNotExist(err) {
			why = "No sshd configuration found: no SSH server here, or one this check does not know."
		}
		return []apitypes.HostCheck{check("ssh-root", root, apitypes.HostCheckUnknown, why, ""), check("ssh-password", pass, apitypes.HostCheckUnknown, why, "")}
	}
	res := []apitypes.HostCheck{}
	switch v := set["permitrootlogin"]; v {
	case "yes":
		res = append(res, check("ssh-root", root, apitypes.HostCheckWarn, "root can log in with a password.", "Set `PermitRootLogin prohibit-password` (or `no`) in sshd_config."))
	default:
		if v == "" {
			v = "prohibit-password"
		}
		res = append(res, check("ssh-root", root, apitypes.HostCheckOK, "PermitRootLogin is "+v+".", ""))
	}
	if set["passwordauthentication"] == "no" {
		res = append(res, check("ssh-password", pass, apitypes.HostCheckOK, "Only keys are accepted.", ""))
	} else {
		res = append(res, check("ssh-password", pass, apitypes.HostCheckWarn, "A password is accepted for SSH, so it can be guessed.", "Set `PasswordAuthentication no` once your key works."))
	}
	return res
}

func (c *Checker) firewall() apitypes.HostCheck {
	const title = "Firewall"
	conf, ok, err := c.read("etc/ufw/ufw.conf")
	switch {
	case err != nil:
		return check("firewall", title, apitypes.HostCheckUnknown, "The agent may not read the ufw settings.", "")
	case !ok:
		return check("firewall", title, apitypes.HostCheckUnknown, "No ufw here. Keelson cannot see nftables, iptables or the firewall of your provider.", "")
	case regexp.MustCompile(`(?mi)^\s*ENABLED\s*=\s*yes`).MatchString(conf):
		return check("firewall", title, apitypes.HostCheckOK, "ufw is switched on (its rules are only readable by root).", "")
	}
	return check("firewall", title, apitypes.HostCheckWarn, "ufw is installed but switched off.", "Allow SSH, 80 and 443, then `ufw enable`.")
}
