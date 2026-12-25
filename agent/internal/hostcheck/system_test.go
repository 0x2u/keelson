package hostcheck

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

// status is the error of a command that ended with an exit status.
type status int

func (s status) Error() string { return "exit status" }
func (s status) ExitCode() int { return int(s) }

type answer struct {
	out string
	err error
}

var missing = answer{err: &exec.Error{Name: "x", Err: exec.ErrNotFound}}

// machine is a system made of files, whose commands answer what commands says; one that is not there is not installed.
func machine(t *testing.T, release string, files map[string]string, commands map[string]answer) *Checker {
	t.Helper()
	root := t.TempDir()
	write(t, root, "etc/os-release", release)
	for rel, text := range files {
		write(t, root, rel, text)
	}
	return &Checker{Root: root, Now: time.Now, TTL: time.Minute, Run: func(_ context.Context, argv ...string) (string, error) {
		line := strings.Join(argv, " ")
		for prefix, a := range commands {
			// The longest match is not needed: the commands of one test do not start alike, but for --security.
			if line == prefix || strings.HasPrefix(line, prefix+" ") && !strings.HasSuffix(line, "--security") {
				return a.out, a.err
			}
		}
		return missing.out, missing.err
	}}
}

// old makes every file of the machine date from that long ago.
func old(t *testing.T, c *Checker, by time.Duration) {
	t.Helper()
	at := time.Now().Add(-by)
	if err := filepath.WalkDir(c.Root, func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		return os.Chtimes(p, at, at)
	}); err != nil {
		t.Fatal(err)
	}
}

func looked(c *Checker) apitypes.HostHealth {
	c.Refresh(context.Background())
	return c.Report(context.Background(), sysinfo.Host{})
}

// want is what a check must say: its status and words of its detail and fix.
type want struct {
	status apitypes.HostCheckStatus
	says   []string
}

func expect(t *testing.T, got apitypes.HostCheck, w want) {
	t.Helper()
	if got.Status != w.status {
		t.Errorf("%s: status %q, want %q: %s", got.ID, got.Status, w.status, got.Detail)
	}
	for _, s := range w.says {
		if !strings.Contains(got.Detail+" | "+got.Fix, s) {
			t.Errorf("%s: %q is not said in %q | %q", got.ID, s, got.Detail, got.Fix)
		}
	}
}

const aptHead = `NOTE: This is only a simulation!
      apt-get needs root privileges for real execution.
      Keep also in mind that locking is deactivated,
      so don't depend on the relevance to the real current situation!
Reading package lists...
Building dependency tree...
Reading state information...
Calculating upgrade...
`

const (
	aptNothing  = aptHead + "0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n"
	aptOrdinary = aptHead + `The following packages will be upgraded:
  tzdata
1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.
Inst tzdata [2024a-0+deb12u1] (2024b-0+deb12u1 Debian:12.8/stable-updates [all])
Conf tzdata (2024b-0+deb12u1 Debian:12.8/stable-updates [all])
`
	aptSecurity = aptHead + `The following NEW packages will be installed:
  linux-image-6.1.0-28-amd64
The following packages will be upgraded:
  libssl3 linux-image-amd64 tzdata
3 upgraded, 1 newly installed, 0 to remove and 0 not upgraded.
Inst libssl3 [3.0.14-1~deb12u2] (3.0.15-1~deb12u1 Debian-Security:12/stable-security [amd64])
Inst linux-image-6.1.0-28-amd64 (6.1.119-1 Debian-Security:12/stable-security [amd64])
Inst linux-image-amd64 [6.1.115-1] (6.1.119-1 Debian-Security:12/stable-security [amd64])
Inst tzdata [2024a-0+deb12u1] (2024b-0+deb12u1 Debian:12.8/stable-updates [all])
Conf libssl3 (3.0.15-1~deb12u1 Debian-Security:12/stable-security [amd64])
`
)

const debian = "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nID=debian\n"

var aptLists = map[string]string{
	"var/lib/apt/lists/deb.debian.org_debian_dists_bookworm_InRelease": "",
	"var/lib/dpkg/status": "",
}

func TestAptUpdates(t *testing.T) {
	for _, tc := range []struct {
		name  string
		apt   answer
		stale bool
		want  want
	}{
		{"up to date", answer{out: aptNothing}, false, want{apitypes.HostCheckOK, []string{"No package update", "package lists of"}}},
		{"ordinary updates are a note", answer{out: aptOrdinary}, false, want{apitypes.HostCheckInfo, []string{"1 package update is waiting", "none of them security", "apt-get upgrade --with-new-pkgs"}}},
		{"security updates, without the new dependency", answer{out: aptSecurity}, false, want{apitypes.HostCheckWarn, []string{"3 package updates are waiting, 2 of them security updates: libssl3, linux-image-amd64", "sudo apt-get update"}}},
		{"stale lists are not up to date", answer{out: aptNothing}, true, want{apitypes.HostCheckUnknown, []string{"last refreshed 30 days ago", "sudo apt-get update"}}},
		{"stale lists with a security update still warn", answer{out: aptSecurity}, true, want{apitypes.HostCheckWarn, []string{"30 days old"}}},
		{"apt missing", missing, false, want{apitypes.HostCheckUnknown, []string{"not installed"}}},
		{"apt failed", answer{out: "E: dpkg was interrupted, you must manually run 'dpkg --configure -a'\n", err: status(100)}, false, want{apitypes.HostCheckUnknown, []string{"dpkg was interrupted"}}},
		{"garbage", answer{out: "Segmentation fault\n"}, false, want{apitypes.HostCheckUnknown, []string{"Segmentation fault"}}},
		{"nothing printed", answer{}, false, want{apitypes.HostCheckUnknown, []string{"nothing the agent understands"}}},
		{"too much printed", answer{out: aptNothing, err: errTooMuch}, false, want{apitypes.HostCheckUnknown, []string{"more than the agent reads"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := machine(t, debian, aptLists, map[string]answer{"apt-get": tc.apt})
			if tc.stale {
				old(t, c, 30*24*time.Hour+time.Hour)
			}
			expect(t, byID(t, looked(c), "updates"), tc.want)
		})
	}
}

func TestAptWithoutListsSaysSo(t *testing.T) {
	c := machine(t, debian, map[string]string{"var/lib/dpkg/status": ""}, map[string]answer{"apt-get": {out: aptNothing}})
	expect(t, byID(t, looked(c), "updates"), want{apitypes.HostCheckUnknown, []string{"no package lists"}})
}

// Old list files are what a stable release has: apt fetching them again today is what counts.
func TestAptListsRefreshedTodayAreFreshWhateverTheirDate(t *testing.T) {
	c := machine(t, debian, aptLists, map[string]answer{"apt-get": {out: aptNothing}})
	old(t, c, 90*24*time.Hour)
	write(t, c.Root, "var/lib/apt/periodic/update-success-stamp", "")
	expect(t, byID(t, looked(c), "updates"), want{status: apitypes.HostCheckOK})
}

const fedora = "NAME=\"Fedora Linux\"\nID=fedora\nVERSION_ID=41\n"

const dnfUpdatesOut = `
bash.x86_64                          5.2.32-1.fc41            updates
openssl-libs.x86_64                  1:3.2.2-9.fc41           updates
python3-a-very-long-name-that-dnf-wraps.noarch
                                     1.0-1.fc41               updates
Obsoleting Packages
grub2-tools.x86_64                   1:2.12-10.fc41           updates
    grub2-tools.x86_64               1:2.12-4.fc41            @anaconda
`

const dnfSecurityOut = `
openssl-libs.x86_64                  1:3.2.2-9.fc41           updates
`

var dnfLists = map[string]string{"var/cache/dnf/updates-abc/repodata/repomd.xml": ""}

const dnfCheck = "dnf -q --cacheonly --setopt=cachedir=/var/cache/dnf check-update"

func TestDnfUpdates(t *testing.T) {
	for _, tc := range []struct {
		name     string
		release  string
		all, sec answer
		stale    bool
		want     want
	}{
		{"up to date", fedora, answer{}, answer{}, false, want{apitypes.HostCheckOK, []string{"No package update"}}},
		{"ordinary updates", fedora, answer{out: dnfUpdatesOut, err: status(100)}, answer{}, false, want{apitypes.HostCheckInfo, []string{"3 package updates", "none of them security", "sudo dnf upgrade --refresh"}}},
		{"security updates", fedora, answer{out: dnfUpdatesOut, err: status(100)}, answer{out: dnfSecurityOut, err: status(100)}, false, want{apitypes.HostCheckWarn, []string{"3 package updates are waiting, 1 of them security updates: openssl-libs"}}},
		{"security unknown when asking fails", fedora, answer{out: dnfUpdatesOut, err: status(100)}, answer{err: status(1)}, false, want{apitypes.HostCheckInfo, []string{"not published here"}}},
		{"CentOS Stream marks nothing", "ID=\"centos\"\nID_LIKE=\"rhel fedora\"\n", answer{out: dnfUpdatesOut, err: status(100)}, answer{}, false, want{apitypes.HostCheckInfo, []string{"not published here"}}},
		{"a RHEL rebuild by ID_LIKE", "ID=\"rocky\"\nID_LIKE=\"rhel centos fedora\"\n", answer{}, answer{}, false, want{status: apitypes.HostCheckOK}},
		{"stale lists", fedora, answer{}, answer{}, true, want{apitypes.HostCheckUnknown, []string{"last refreshed 10 days ago", "sudo dnf makecache"}}},
		{"dnf missing", fedora, missing, missing, false, want{apitypes.HostCheckUnknown, []string{"not installed"}}},
		{"no cache for the agent", fedora, answer{out: "Error: Cache-only enabled but no cache for 'fedora'\n", err: status(1)}, answer{}, false, want{apitypes.HostCheckUnknown, []string{"Cache-only enabled"}}},
		{"garbage", fedora, answer{out: "Traceback (most recent call last):\n", err: status(100)}, answer{}, false, want{apitypes.HostCheckUnknown, []string{"Traceback"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := machine(t, tc.release, dnfLists, map[string]answer{dnfCheck: tc.all, dnfCheck + " --security": tc.sec})
			if tc.stale {
				old(t, c, 10*24*time.Hour+time.Hour)
			}
			expect(t, byID(t, looked(c), "updates"), tc.want)
		})
	}
}

const arch = "NAME=\"Arch Linux\"\nID=arch\n"

func TestArchUpdates(t *testing.T) {
	for _, tc := range []struct {
		name string
		a    answer
		want want
	}{
		{"up to date", answer{err: status(2)}, want{apitypes.HostCheckOK, []string{"No package update"}}},
		{"updates", answer{out: "linux 6.11.5.arch1-1 -> 6.12.1.arch1-1\nopenssl 3.3.2-1 -> 3.4.0-1\n"}, want{apitypes.HostCheckInfo, []string{"2 package updates", "does not say which", "sudo pacman -Syu"}}},
		{"checkupdates missing", missing, want{apitypes.HostCheckUnknown, []string{"pacman-contrib"}}},
		{"no network", answer{out: "==> ERROR: Cannot fetch updates\n", err: status(1)}, want{apitypes.HostCheckUnknown, []string{"Cannot fetch"}}},
		{"garbage", answer{out: "what\n"}, want{apitypes.HostCheckUnknown, []string{"what"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := machine(t, arch, nil, map[string]answer{"checkupdates": tc.a})
			expect(t, byID(t, looked(c), "updates"), tc.want)
		})
	}
}

const alpine = "NAME=\"Alpine Linux\"\nID=alpine\n"

const apkHead = "Installed:                                Available:\n"

func TestAlpineUpdates(t *testing.T) {
	lists := map[string]string{"var/cache/apk/APKINDEX.0123abcd.tar.gz": ""}
	for _, tc := range []struct {
		name  string
		a     answer
		stale bool
		want  want
	}{
		{"up to date", answer{out: apkHead}, false, want{status: apitypes.HostCheckOK}},
		{"updates", answer{out: apkHead + "busybox-1.36.1-r15                      < 1.36.1-r19 \nlibcrypto3-3.1.4-r2                     < 3.1.7-r1 \n"}, false, want{apitypes.HostCheckInfo, []string{"2 package updates", "sudo apk upgrade"}}},
		{"stale lists", answer{out: apkHead}, true, want{apitypes.HostCheckUnknown, []string{"sudo apk update"}}},
		{"apk missing", missing, false, want{apitypes.HostCheckUnknown, []string{"not installed"}}},
		{"garbage", answer{out: "ERROR: Unable to lock database\n"}, false, want{apitypes.HostCheckUnknown, []string{"Unable to lock"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := machine(t, alpine, lists, map[string]answer{"apk version -l <": tc.a})
			if tc.stale {
				old(t, c, 30*24*time.Hour)
			}
			expect(t, byID(t, looked(c), "updates"), tc.want)
		})
	}
}

func TestRebootRequiredFile(t *testing.T) {
	c := machine(t, debian, nil, nil)
	expect(t, c.reboot(context.Background(), familyDebian), want{status: apitypes.HostCheckOK})
	write(t, c.Root, "run/reboot-required", "*** System restart required ***\n")
	expect(t, c.reboot(context.Background(), familyDebian), want{apitypes.HostCheckWarn, []string{"sudo systemctl reboot"}})
	write(t, c.Root, "run/reboot-required.pkgs", "linux-image-6.1\nlibc6\nlibc6\n")
	expect(t, c.reboot(context.Background(), familyDebian), want{apitypes.HostCheckWarn, []string{"libc6, linux-image-6.1."}})
	// Neither a kernel nor a core library: worth a note.
	write(t, c.Root, "run/reboot-required.pkgs", "some-daemon\n")
	expect(t, c.reboot(context.Background(), familyDebian), want{apitypes.HostCheckInfo, []string{"some-daemon"}})
}

func TestRestartNeededForANewerKernel(t *testing.T) {
	for _, tc := range []struct {
		name, release, running string
		installed              []string
		want                   want
	}{
		{"debian without the reboot-required hook", debian, "6.1.0-20-amd64", []string{"boot/vmlinuz-6.1.0-20-amd64", "boot/vmlinuz-6.1.0-28-amd64"}, want{apitypes.HostCheckWarn, []string{"6.1.0-28-amd64"}}},
		{"another flavour is not an upgrade", debian, "6.1.0-28-cloud-amd64", []string{"boot/vmlinuz-6.1.0-28-cloud-amd64", "boot/vmlinuz-6.10.3-amd64"}, want{status: apitypes.HostCheckOK}},
		{"arch removed the running kernel", arch, "6.11.5-arch1-1", []string{"usr/lib/modules/6.12.1-arch1-1/vmlinuz"}, want{apitypes.HostCheckWarn, []string{"6.11.5-arch1-1 is not installed"}}},
		{"arch switched to the lts kernel", arch, "6.11.5-arch1-1", []string{"usr/lib/modules/6.6.58-1-lts/vmlinuz"}, want{status: apitypes.HostCheckWarn}},
		{"arch running the installed one", arch, "6.12.1-arch1-1", []string{"usr/lib/modules/6.12.1-arch1-1/vmlinuz", "usr/lib/modules/6.6.58-1-lts/vmlinuz"}, want{status: apitypes.HostCheckOK}},
		{"arch without a kernel to compare (a container)", arch, "6.12.1-arch1-1", nil, want{status: apitypes.HostCheckUnknown}},
		{"alpine upgraded", alpine, "6.6.58-0-lts", []string{"lib/modules/6.6.63-0-lts/modules.order"}, want{apitypes.HostCheckWarn, []string{"sudo reboot"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			files := map[string]string{"proc/sys/kernel/osrelease": tc.running + "\n"}
			for _, f := range tc.installed {
				files[f] = ""
			}
			c := machine(t, tc.release, files, nil)
			expect(t, byID(t, looked(c), "reboot"), tc.want)
		})
	}
}

func TestNeedsRestarting(t *testing.T) {
	kernel := map[string]string{
		"proc/sys/kernel/osrelease":                       "5.14.0-427.el9_4.x86_64\n",
		"usr/lib/modules/5.14.0-427.el9_4.x86_64/vmlinuz": "",
	}
	for _, tc := range []struct {
		name  string
		a     answer
		newer bool
		want  want
	}{
		{"needed", answer{out: "Core libraries or services have been updated since boot-up:\n  * kernel\n  * glibc\n\nReboot is required to fully utilize these updates.\n", err: status(1)}, false, want{apitypes.HostCheckWarn, []string{"kernel, glibc"}}},
		{"not needed", answer{out: "No core libraries or services have been updated since boot-up.\nReboot should not be necessary.\n"}, false, want{status: apitypes.HostCheckOK}},
		{"missing, the kernel is all that is known", missing, false, want{apitypes.HostCheckUnknown, []string{"dnf-utils"}}},
		{"missing, a newer kernel", missing, true, want{apitypes.HostCheckWarn, []string{"5.14.0-427.13.1.el9_4.x86_64 is installed"}}},
		{"failed", answer{out: "Permission denied\n", err: status(1)}, false, want{apitypes.HostCheckUnknown, []string{"Permission denied"}}},
		{"cut short", answer{err: errors.New("signal: killed")}, false, want{apitypes.HostCheckUnknown, []string{"signal: killed"}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := machine(t, "ID=\"rhel\"\n", kernel, map[string]answer{"needs-restarting -r": tc.a})
			if tc.newer {
				write(t, c.Root, "usr/lib/modules/5.14.0-427.13.1.el9_4.x86_64/vmlinuz", "")
			}
			expect(t, byID(t, looked(c), "reboot"), tc.want)
		})
	}
}

func TestReportNeverRunsThePackageCommands(t *testing.T) {
	c := machine(t, debian, aptLists, nil)
	c.Run = func(_ context.Context, argv ...string) (string, error) {
		t.Errorf("a request ran %v", argv)
		return "", nil
	}
	h := c.Report(context.Background(), sysinfo.Host{})
	expect(t, byID(t, h, "updates"), want{apitypes.HostCheckUnknown, []string{"not looked"}})
	expect(t, byID(t, h, "reboot"), want{apitypes.HostCheckUnknown, []string{"not looked"}})
}

// What a look found shows at once, not when the report cached before it expires.
func TestRefreshReplacesTheCachedReport(t *testing.T) {
	c := machine(t, debian, aptLists, map[string]answer{"apt-get": {out: aptSecurity}})
	c.Report(context.Background(), sysinfo.Host{})
	expect(t, byID(t, looked(c), "updates"), want{status: apitypes.HostCheckWarn})
}

func TestPackageStampFollowsAnUpgrade(t *testing.T) {
	c := machine(t, debian, aptLists, nil)
	old(t, c, time.Hour)
	before := c.packageStamp()
	if before != c.packageStamp() {
		t.Error("the stamp of a machine that did not change changed")
	}
	write(t, c.Root, "var/lib/dpkg/status", "Package: x\n")
	if c.packageStamp() == before {
		t.Error("an upgrade did not change the stamp")
	}
}

func TestAutomaticSecurityUpdatesAreSaidNotCounted(t *testing.T) {
	c := machine(t, debian, aptLists, nil)
	expect(t, byID(t, looked(c), "auto-updates"), want{status: apitypes.HostCheckInfo}) // a matter of taste, not a problem
	write(t, c.Root, "etc/apt/apt.conf.d/20auto-upgrades", "APT::Periodic::Update-Package-Lists \"1\";\nAPT::Periodic::Unattended-Upgrade \"1\";\n")
	expect(t, byID(t, looked(c), "auto-updates"), want{status: apitypes.HostCheckOK})
}
