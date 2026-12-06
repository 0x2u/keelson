package hostcheck

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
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
	for _, id := range []string{"disk", "memory", "updates", "ssh", "firewall", "docker-ports", "open-services", "container-escape"} {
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

func TestAutomaticSecurityUpdatesAreSaidNotCounted(t *testing.T) {
	root := t.TempDir()
	write(t, root, "var/lib/dpkg/status", "")
	if got := byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "auto-updates"); got.Status != apitypes.HostCheckInfo {
		t.Errorf("a matter of taste, not a problem: %+v", got)
	}
	write(t, root, "etc/apt/apt.conf.d/20auto-upgrades", "APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\n")
	if got := byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "auto-updates"); got.Status != apitypes.HostCheckOK {
		t.Errorf("switched on: %+v", got)
	}
}

func TestAnUnreadableSSHDropInIsSaidNotGuessed(t *testing.T) {
	report := func(conf map[string]string, locked ...string) apitypes.HostCheck {
		root := t.TempDir()
		for rel, text := range conf {
			write(t, root, rel, text)
		}
		for _, rel := range locked {
			write(t, root, rel, "PermitRootLogin yes\n")
			if err := os.Chmod(filepath.Join(root, rel), 0); err != nil {
				t.Fatal(err)
			}
		}
		for _, rel := range locked {
			if _, err := os.ReadFile(filepath.Join(root, rel)); err == nil {
				t.Skip("running as a user that reads everything")
			}
		}
		return byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "ssh")
	}
	main := "Include /etc/ssh/sshd_config.d/*.conf\n"
	// The hardening file is read before the locked one: its values stand.
	if got := report(map[string]string{"etc/ssh/sshd_config": main, "etc/ssh/sshd_config.d/00-hardening.conf": "PermitRootLogin no\nPasswordAuthentication no\n"}, "etc/ssh/sshd_config.d/50-cloud.conf"); got.Status != apitypes.HostCheckOK {
		t.Errorf("both found before the locked file: %+v", got)
	}
	// Root is known to be refused; the other accounts' setting is not known: still fine for what matters.
	if got := report(map[string]string{"etc/ssh/sshd_config": main, "etc/ssh/sshd_config.d/00-hardening.conf": "PermitRootLogin no\n"}, "etc/ssh/sshd_config.d/50-cloud.conf"); got.Status != apitypes.HostCheckOK || !strings.Contains(got.Detail, "not known") {
		t.Errorf("root known: %+v", got)
	}
	// Nothing found before the locked file: it may be the one that decides.
	if got := report(map[string]string{"etc/ssh/sshd_config": main}, "etc/ssh/sshd_config.d/10-first.conf"); got.Status != apitypes.HostCheckUnknown {
		t.Errorf("nothing known: %+v", got)
	}
}

func TestSSHOnlyCountsRootWithAPassword(t *testing.T) {
	report := func(conf map[string]string) apitypes.HostCheck {
		root := t.TempDir()
		for rel, text := range conf {
			write(t, root, rel, text)
		}
		return byID(t, checker(root, "", nil).Report(context.Background(), sysinfo.Host{}), "ssh")
	}
	// Debian's layout: the Include comes first, so the drop-in wins over what the main file says later.
	if got := report(map[string]string{
		"etc/ssh/sshd_config":                     "Include /etc/ssh/sshd_config.d/*.conf\nPermitRootLogin yes\nPasswordAuthentication yes\n",
		"etc/ssh/sshd_config.d/00-hardening.conf": "PermitRootLogin no\nPasswordAuthentication no\n",
	}); got.Status != apitypes.HostCheckOK {
		t.Errorf("the drop-in is read first: %+v", got)
	}
	if got := report(map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\n"}); got.Status != apitypes.HostCheckWarn {
		t.Errorf("root with a password is the one that counts: %+v", got)
	}
	if got := report(map[string]string{"etc/ssh/sshd_config": "# defaults\n"}); got.Status != apitypes.HostCheckInfo || !strings.Contains(got.Detail, "prohibit-password") {
		t.Errorf("passwords for other accounts are said, not counted: %+v", got)
	}
	if got := report(map[string]string{"etc/ssh/sshd_config": "PermitRootLogin yes\nMatch User backup\n  PasswordAuthentication no\n"}); got.Status != apitypes.HostCheckWarn {
		t.Errorf("a Match block is for some users, not the default: %+v", got)
	}
}

// proc writes /proc/net files with one socket per line, in the kernel's format.
func proc(t *testing.T, root string, tcp, tcp6, udp []string) {
	t.Helper()
	const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
	lines := func(entries []string, state string) string {
		out := head
		for i, e := range entries {
			out += fmt.Sprintf("   %d: %s 00000000:0000 %s 00000000:00000000 00:00000000 00000000     0        0 %d\n", i, e, state, 1000+i)
		}
		return out
	}
	write(t, root, "proc/net/tcp", lines(tcp, "0A"))
	write(t, root, "proc/net/tcp6", lines(tcp6, "0A"))
	write(t, root, "proc/net/udp", lines(udp, "07"))
}

func TestSocketsAreReadInTheKernelsByteOrder(t *testing.T) {
	for in, want := range map[string]string{
		"0100007F:0035":                         "127.0.0.1:53",
		"00000000:1538":                         "0.0.0.0:5432",
		"0101A8C0:1F90":                         "192.168.1.1:8080",
		"00000000000000000000000000000000:1538": "[::]:5432",
		"00000000000000000000000001000000:0016": "[::1]:22",
		"0000000000000000FFFF00000100007F:0050": "127.0.0.1:80",
	} {
		l, ok := parseSocket(in, "tcp")
		if got := netip.AddrPortFrom(l.Addr, l.Port).String(); !ok || got != want {
			t.Errorf("%s: %s, want %s", in, got, want)
		}
	}
}

func TestExposure(t *testing.T) {
	const (
		anyPG    = "00000000:1538" // 0.0.0.0:5432
		localPG  = "0100007F:1538" // 127.0.0.1:5432
		anyDev   = "00000000:0BB8" // 0.0.0.0:3000
		any443   = "00000000:01BB"
		anySSH   = "00000000:1991" // 0.0.0.0:6545, the sshd Port
		anyAdmin = "00000000:07E3" // 0.0.0.0:2019
		anyRedis = "00000000:18EB" // 0.0.0.0:6379, the docker-proxy of a published port
		anyLLMNR = "00000000:14EB" // 0.0.0.0:5355
		v6PG     = "00000000000000000000000000000000:1538"
	)
	report := func(ufw string, tcp, tcp6, udp []string, cts []Container) apitypes.HostHealth {
		root := t.TempDir()
		proc(t, root, tcp, tcp6, udp)
		write(t, root, "etc/ssh/sshd_config", "Port 6545\n")
		if ufw != "" {
			write(t, root, "etc/ufw/ufw.conf", "ENABLED="+ufw+"\n")
		}
		c := checker(root, "", nil)
		c.Containers = func(context.Context) ([]Container, error) { return cts, nil }
		return c.Report(context.Background(), sysinfo.Host{})
	}

	t.Run("a quiet machine", func(t *testing.T) {
		h := report("yes", []string{localPG, any443, anySSH}, nil, nil, nil)
		for _, id := range []string{"docker-ports", "open-services", "amplification", "open-ports", "container-escape"} {
			if c := byID(t, h, id); c.Status != apitypes.HostCheckOK {
				t.Errorf("%s: %+v", id, c)
			}
		}
	})

	t.Run("a port Docker publishes is open whatever ufw says, and a database there is critical", func(t *testing.T) {
		redis := Container{Name: "cache", Published: []Published{{IP: "0.0.0.0", Port: 6379, Proto: "tcp"}, {IP: "::", Port: 6379, Proto: "tcp"}}}
		web := Container{Name: "site", Published: []Published{{IP: "0.0.0.0", Port: 443, Proto: "tcp"}, {IP: "127.0.0.1", Port: 8080, Proto: "tcp"}}}
		h := report("yes", []string{anyRedis, any443}, nil, nil, []Container{redis, web})
		got := byID(t, h, "docker-ports")
		if got.Status != apitypes.HostCheckCritical || !strings.Contains(got.Detail, "Redis on tcp 6379 (cache)") || strings.Contains(got.Detail, "site") {
			t.Errorf("redis published on every address, not the web or the loopback: %+v", got)
		}
		if o := byID(t, h, "open-services"); o.Status != apitypes.HostCheckOK {
			t.Errorf("a published port is said once, by the Docker check: %+v", o)
		}
		app := Container{Name: "app", Published: []Published{{Port: 3000, Proto: "tcp"}}}
		if got := byID(t, report("yes", nil, nil, nil, []Container{app}), "docker-ports"); got.Status != apitypes.HostCheckWarn || !strings.Contains(got.Detail, "tcp 3000 (app)") {
			t.Errorf("another port: a warning: %+v", got)
		}
	})

	t.Run("a database on every address: a warning behind ufw, critical without", func(t *testing.T) {
		if got := byID(t, report("yes", []string{anyPG}, []string{v6PG}, nil, nil), "open-services"); got.Status != apitypes.HostCheckWarn || strings.Count(got.Detail, "PostgreSQL") != 1 {
			t.Errorf("behind ufw, said once for both families: %+v", got)
		}
		if got := byID(t, report("no", []string{anyPG}, nil, nil, nil), "open-services"); got.Status != apitypes.HostCheckCritical {
			t.Errorf("no firewall: %+v", got)
		}
		if got := byID(t, report("yes", []string{anyAdmin}, nil, nil, nil), "open-services"); got.Status != apitypes.HostCheckCritical || !strings.Contains(got.Detail, "Caddy admin API") {
			t.Errorf("a control port is critical even behind ufw: %+v", got)
		}
	})

	t.Run("amplifiers and other ports are weighed by the firewall", func(t *testing.T) {
		h := report("yes", []string{anyDev, anySSH, anyLLMNR}, nil, []string{anyLLMNR}, nil)
		if got := byID(t, h, "amplification"); got.Status != apitypes.HostCheckInfo || !strings.Contains(got.Detail, "LLMNR (udp 5355)") {
			t.Errorf("behind ufw, said: %+v", got)
		}
		if got := byID(t, h, "open-ports"); got.Status != apitypes.HostCheckInfo || !strings.Contains(got.Detail, "3000") || strings.Contains(got.Detail, "6545") || strings.Contains(got.Detail, "5355") {
			t.Errorf("3000 behind ufw, the SSH port and LLMNR's TCP side left out: %+v", got)
		}
		h = report("no", []string{anyDev}, nil, []string{anyLLMNR}, nil)
		for _, id := range []string{"amplification", "open-ports", "firewall"} {
			if got := byID(t, h, id); got.Status != apitypes.HostCheckWarn {
				t.Errorf("no firewall, %s: %+v", id, got)
			}
		}
		if got := byID(t, report("no", []string{any443, anySSH}, nil, nil, nil), "firewall"); got.Status != apitypes.HostCheckInfo {
			t.Errorf("ufw off with only SSH and the web open changes little: %+v", got)
		}
	})

	t.Run("a container that can take over the machine", func(t *testing.T) {
		cts := []Container{{Name: "portainer", DockerSocket: true}, {Name: "tools", Privileged: true, Caps: []string{"NET_ADMIN"}}, {Name: "agent", HostPID: true, Caps: []string{"CAP_SYS_ADMIN"}}, {Name: "site", Caps: []string{"NET_BIND_SERVICE"}}}
		got := byID(t, report("yes", nil, nil, nil, cts), "container-escape")
		for _, want := range []string{"portainer: holds the Docker socket", "tools: privileged", "agent: sees the machine's processes, capability CAP_SYS_ADMIN"} {
			if !strings.Contains(got.Detail, want) {
				t.Errorf("want %q in %q", want, got.Detail)
			}
		}
		if got.Status != apitypes.HostCheckWarn || strings.Contains(got.Detail, "site") || strings.Contains(got.Detail, "NET_ADMIN") {
			t.Errorf("%+v", got)
		}
	})

	t.Run("without an engine or /proc, unknown", func(t *testing.T) {
		h := checker(t.TempDir(), "", nil).Report(context.Background(), sysinfo.Host{})
		for _, id := range []string{"docker-ports", "open-services", "container-escape"} {
			if c := byID(t, h, id); c.Status != apitypes.HostCheckUnknown {
				t.Errorf("%s: %+v", id, c)
			}
		}
	})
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
