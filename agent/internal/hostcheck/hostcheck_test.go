package hostcheck

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

func write(t *testing.T, root, rel, text string) {
	t.Helper()
	p := filepath.Join(root, rel)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func checker(root string, apt string, aptErr error) *Checker {
	return &Checker{Root: root, Now: time.Now, TTL: time.Minute,
		Run: func(context.Context, ...string) (string, error) { return apt, aptErr }}
}

func byID(t *testing.T, h apitypes.HostHealth, id string) apitypes.HostCheck {
	t.Helper()
	for _, c := range h.Checks {
		if c.ID == id {
			return c
		}
	}
	t.Fatalf("no check %q in %+v", id, h.Checks)
	return apitypes.HostCheck{}
}

func TestAnEmptyMachineIsReportedAsUnknownNotAsFine(t *testing.T) {
	h := checker(t.TempDir(), "", nil).Report(context.Background(), sysinfo.Host{})
	for _, id := range []string{"disk", "memory", "updates", "ssh-root", "ssh-password", "firewall"} {
		if c := byID(t, h, id); c.Status != apitypes.HostCheckUnknown {
			t.Errorf("%s: what cannot be read is unknown, not %q (%s)", id, c.Status, c.Detail)
		}
	}
}

func TestDiskAndMemoryThresholds(t *testing.T) {
	const gb = 1 << 30
	for _, tc := range []struct {
		usedPct int
		want    apitypes.HostCheckStatus
	}{{50, apitypes.HostCheckOK}, {84, apitypes.HostCheckOK}, {85, apitypes.HostCheckWarn}, {94, apitypes.HostCheckWarn}, {95, apitypes.HostCheckCritical}} {
		d := &sysinfo.Disk{Total: 100 * gb, Free: uint64(100-tc.usedPct) * gb}
		if got := diskCheck(d); got.Status != tc.want {
			t.Errorf("disk %d%% used: %q, want %q", tc.usedPct, got.Status, tc.want)
		}
	}
	for _, tc := range []struct {
		availPct int
		want     apitypes.HostCheckStatus
	}{{50, apitypes.HostCheckOK}, {16, apitypes.HostCheckOK}, {14, apitypes.HostCheckWarn}, {4, apitypes.HostCheckCritical}} {
		m := &sysinfo.Memory{Total: 100 * gb, Available: uint64(tc.availPct) * gb}
		if got := memoryCheck(m); got.Status != tc.want {
			t.Errorf("memory %d%% available: %q, want %q", tc.availPct, got.Status, tc.want)
		}
	}
}

func TestRebootRequiredNamesThePackages(t *testing.T) {
	root := t.TempDir()
	c := checker(root, "", nil)
	if got := c.reboot(); got.Status != apitypes.HostCheckOK {
		t.Errorf("no file, no restart: %+v", got)
	}
	write(t, root, "var/run/reboot-required", "*** System restart required ***\n")
	write(t, root, "var/run/reboot-required.pkgs", "linux-image-6.1\nlibc6\n")
	got := c.reboot()
	if got.Status != apitypes.HostCheckWarn || !strings.Contains(got.Detail, "libc6, linux-image-6.1") {
		t.Errorf("a restart is waiting, with its packages: %+v", got)
	}
}

const simulated = `Reading package lists...
Inst libssl3 [3.0.1] (3.0.2 Debian-Security:12/stable-security [amd64])
Inst tzdata [2024a] (2024b Debian:12.5/stable [all])
Conf libssl3 (3.0.2 Debian-Security:12/stable-security [amd64])
`

func TestUpdatesCountSecurityOnesFromTheArchive(t *testing.T) {
	root := t.TempDir()
	write(t, root, "var/lib/dpkg/status", "")
	h := checker(root, simulated, nil).Report(context.Background(), sysinfo.Host{})
	if got := byID(t, h, "updates"); got.Status != apitypes.HostCheckWarn || !strings.Contains(got.Detail, "2 package updates") || !strings.Contains(got.Detail, "1 of them security") {
		t.Errorf("one security update among two: %+v", got)
	}
	h = checker(root, "Reading package lists...\n", nil).Report(context.Background(), sysinfo.Host{})
	if got := byID(t, h, "updates"); got.Status != apitypes.HostCheckOK {
		t.Errorf("nothing waiting: %+v", got)
	}
	h = checker(root, "", errors.New("no such file")).Report(context.Background(), sysinfo.Host{})
	if got := byID(t, h, "updates"); got.Status != apitypes.HostCheckUnknown {
		t.Errorf("apt that cannot run is unknown, not fine: %+v", got)
	}
}

func TestAutomaticSecurityUpdates(t *testing.T) {
	root := t.TempDir()
	write(t, root, "var/lib/dpkg/status", "")
	if got := byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "auto-updates"); got.Status != apitypes.HostCheckWarn {
		t.Errorf("no configuration: %+v", got)
	}
	write(t, root, "etc/apt/apt.conf.d/20auto-upgrades", "APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\n")
	if got := byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "auto-updates"); got.Status != apitypes.HostCheckOK {
		t.Errorf("switched on: %+v", got)
	}
}

func TestSSHTakesTheFirstValueLikeSshdAndFollowsIncludes(t *testing.T) {
	root := t.TempDir()
	// Debian's layout: the Include comes first, so the drop-in wins over what the main file says later.
	write(t, root, "etc/ssh/sshd_config", "Include /etc/ssh/sshd_config.d/*.conf\nPermitRootLogin yes\nPasswordAuthentication yes\n")
	write(t, root, "etc/ssh/sshd_config.d/00-hardening.conf", "PermitRootLogin no\nPasswordAuthentication no\n")
	h := checker(root, "", nil).Report(context.Background(), sysinfo.Host{})
	if r, p := byID(t, h, "ssh-root"), byID(t, h, "ssh-password"); r.Status != apitypes.HostCheckOK || p.Status != apitypes.HostCheckOK {
		t.Errorf("the drop-in is read first: %+v %+v", r, p)
	}

	root = t.TempDir()
	write(t, root, "etc/ssh/sshd_config", "PermitRootLogin yes\nMatch User backup\n  PasswordAuthentication no\n")
	h = checker(root, "", nil).Report(context.Background(), sysinfo.Host{})
	if r := byID(t, h, "ssh-root"); r.Status != apitypes.HostCheckWarn {
		t.Errorf("root with a password: %+v", r)
	}
	if p := byID(t, h, "ssh-password"); p.Status != apitypes.HostCheckWarn {
		t.Errorf("a Match block is for some users, not the default: %+v", p)
	}

	root = t.TempDir()
	write(t, root, "etc/ssh/sshd_config", "# nothing set\n")
	h = checker(root, "", nil).Report(context.Background(), sysinfo.Host{})
	if r := byID(t, h, "ssh-root"); r.Status != apitypes.HostCheckOK || !strings.Contains(r.Detail, "prohibit-password") {
		t.Errorf("the default of OpenSSH: %+v", r)
	}
}

func TestFirewall(t *testing.T) {
	root := t.TempDir()
	write(t, root, "etc/ufw/ufw.conf", "# comment\nENABLED=no\n")
	if got := checker(root, "", nil).firewall(); got.Status != apitypes.HostCheckWarn {
		t.Errorf("ufw off: %+v", got)
	}
	write(t, root, "etc/ufw/ufw.conf", "ENABLED=yes\n")
	if got := checker(root, "", nil).firewall(); got.Status != apitypes.HostCheckOK {
		t.Errorf("ufw on: %+v", got)
	}
}

func TestTheReportIsKeptForTheTTL(t *testing.T) {
	root := t.TempDir()
	write(t, root, "var/lib/dpkg/status", "")
	calls := 0
	now := time.Unix(1_000_000, 0)
	c := &Checker{Root: root, TTL: time.Minute, Now: func() time.Time { return now },
		Run: func(context.Context, ...string) (string, error) { calls++; return "", nil }}
	c.Report(context.Background(), sysinfo.Host{})
	c.Report(context.Background(), sysinfo.Host{})
	if calls != 1 {
		t.Errorf("apt is slow: one run for two looks inside the TTL, got %d", calls)
	}
	now = now.Add(2 * time.Minute)
	c.Report(context.Background(), sysinfo.Host{})
	if calls != 2 {
		t.Errorf("a look after the TTL works it out again, got %d runs", calls)
	}
}
