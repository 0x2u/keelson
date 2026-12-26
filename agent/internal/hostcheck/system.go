package hostcheck

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// The packages of the system: which updates wait, and whether a restart does. Asking takes seconds and the answer changes a
// few times a day, so Watch asks in the background and Report only reads what it found.

const (
	// systemEvery is how often the packages are looked at again when nothing changed; systemPoll how often the package
	// database and lists are stat'ed, so that the answer follows an upgrade or a refresh made by hand.
	systemEvery = 6 * time.Hour
	systemPoll  = 10 * time.Minute
	// firstLook leaves the start of the agent, and often of the machine, to what has to be served.
	firstLook = time.Minute
	// staleAfter is how old the package lists may be before "nothing is waiting" stops meaning anything.
	staleAfter = 7 * 24 * time.Hour
	// listed is how many package names a detail names.
	listed = 5
)

// Watch looks at the packages shortly after the start, then every few hours and soon after they change, until ctx ends.
func (c *Checker) Watch(ctx context.Context) {
	var seen string
	var at time.Time
	for wait := firstLook; ; wait = systemPoll {
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		if stamp := c.packageStamp(); stamp != seen || c.Now().Sub(at) >= systemEvery {
			c.Refresh(ctx)
			seen, at = stamp, c.Now()
		}
	}
}

// Refresh runs the package checks now. It is what Watch does; nothing that answers a request calls it.
func (c *Checker) Refresh(ctx context.Context) {
	family := c.family()
	checks := append(c.updates(ctx, family), c.reboot(ctx, family))
	if ctx.Err() != nil {
		return // cut short by a shutdown: the commands failed for that reason only
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.system, c.at = checks, time.Time{}
}

// notLooked is what Report says of the packages before the first look ended.
func notLooked() []apitypes.HostCheck {
	const later = "The agent has not looked at the packages yet: it does in the background, shortly after it starts."
	return []apitypes.HostCheck{
		check("updates", updatesTitle, apitypes.HostCheckUnknown, later, ""),
		check("reboot", rebootTitle, apitypes.HostCheckUnknown, later, ""),
	}
}

// packageStamp changes when a package is installed or the lists are refreshed.
func (c *Checker) packageStamp() string {
	var b strings.Builder
	for _, p := range []string{
		"var/lib/dpkg/status", "var/lib/apt/lists", "var/lib/apt/periodic/update-success-stamp",
		"var/lib/rpm", "usr/lib/sysimage/rpm", "var/cache/dnf", "var/cache/libdnf5",
		"var/lib/pacman/local", "lib/apk/db/installed", "var/cache/apk",
		"run/reboot-required", "var/run/reboot-required",
	} {
		if fi, err := os.Stat(c.path(p)); err == nil {
			fmt.Fprintf(&b, "%s=%d;", p, fi.ModTime().UnixNano())
		}
	}
	return b.String()
}

// The families of systems that are updated the same way.
const (
	familyDebian = "debian"
	familyDNF    = "dnf"
	familyArch   = "arch"
	familyAlpine = "alpine"
)

// osRelease is ID and ID_LIKE of the system, ID first.
func (c *Checker) osRelease() []string {
	text, ok, err := c.read("etc/os-release")
	if !ok || err != nil {
		text, _, _ = c.read("usr/lib/os-release")
	}
	var id, like []string
	for _, line := range strings.Split(text, "\n") {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		switch value = strings.Trim(value, `"'`); key {
		case "ID":
			id = strings.Fields(value)
		case "ID_LIKE":
			like = strings.Fields(value)
		}
	}
	return append(id, like...)
}

func (c *Checker) family() string {
	for _, id := range c.osRelease() {
		switch id {
		case "debian", "ubuntu":
			return familyDebian
		case "fedora", "rhel", "centos":
			return familyDNF
		case "arch", "archlinux":
			return familyArch
		case "alpine":
			return familyAlpine
		}
	}
	if _, ok, _ := c.read("var/lib/dpkg/status"); ok {
		return familyDebian
	}
	return ""
}

const updatesTitle = "Operating system updates"

// pending is what a system says is waiting to be updated.
type pending struct {
	total int
	// security are the packages whose update fixes a security problem; marked is false on a system that does not say which do.
	security []string
	marked   bool
}

// updateCheck words what is waiting, the same way for every system. refreshed is when the package lists were last fetched.
func (c *Checker) updateCheck(p pending, refreshed time.Time, unmarked, upgrade, refresh string) apitypes.HostCheck {
	age := c.Now().Sub(refreshed)
	lists := "package lists of " + refreshed.UTC().Format("2 January 2006")
	if age > staleAfter {
		lists += fmt.Sprintf(", %d days old", int(age.Hours()/24))
	}
	updates := fmt.Sprintf("%d package update%s waiting", p.total, pluralAre(p.total))
	switch {
	case len(p.security) > 0:
		return check("updates", updatesTitle, apitypes.HostCheckWarn,
			fmt.Sprintf("%s, %d of them security updates: %s (%s).", updates, len(p.security), some(p.security), lists), "Run `"+upgrade+"` on the machine.")
	case age > staleAfter:
		return check("updates", updatesTitle, apitypes.HostCheckUnknown,
			fmt.Sprintf("The package lists were last refreshed %d days ago, on %s: what was published since is not counted (%s then).", int(age.Hours()/24), refreshed.UTC().Format("2 January 2006"), updates),
			"Run `"+refresh+"` on the machine.")
	case p.total == 0:
		return check("updates", updatesTitle, apitypes.HostCheckOK, fmt.Sprintf("No package update is waiting (%s).", lists), "")
	case !p.marked:
		return check("updates", updatesTitle, apitypes.HostCheckInfo, fmt.Sprintf("%s (%s). %s", updates, lists, unmarked), "Run `"+upgrade+"` on the machine.")
	}
	return check("updates", updatesTitle, apitypes.HostCheckInfo, fmt.Sprintf("%s, none of them security updates (%s).", updates, lists), "Run `"+upgrade+"` on the machine.")
}

func pluralAre(n int) string {
	if n == 1 {
		return " is"
	}
	return "s are"
}

// some names the first packages of a list.
func some(names []string) string {
	s := strings.Join(names[:min(len(names), listed)], ", ")
	if len(names) > listed {
		s += fmt.Sprintf(" and %d more", len(names)-listed)
	}
	return s
}

func unknownUpdates(detail, fix string) []apitypes.HostCheck {
	return []apitypes.HostCheck{check("updates", updatesTitle, apitypes.HostCheckUnknown, detail, fix)}
}

// failed says why a command gave no answer: its error, with the first line it printed.
func failed(command, out string, err error) string {
	if errors.Is(err, exec.ErrNotFound) {
		return command + " is not installed or not in the agent's PATH."
	}
	said := ""
	if line, _, _ := strings.Cut(strings.TrimSpace(out), "\n"); line != "" {
		if len(line) > 200 {
			line = strings.ToValidUTF8(line[:200], "") + "…"
		}
		said = " (" + line + ")"
	}
	if err == nil {
		return command + " printed nothing the agent understands" + said + "."
	}
	return command + " failed: " + err.Error() + said + "."
}

// exitCode is the status a command ended with, -1 when it did not run to an end.
func exitCode(err error) int {
	if err == nil {
		return 0
	}
	var e interface{ ExitCode() int }
	if errors.As(err, &e) {
		return e.ExitCode()
	}
	return -1
}

// newest is the latest modification among the files that match the patterns, zero when none exists.
func (c *Checker) newest(patterns ...string) time.Time {
	var at time.Time
	for _, pattern := range patterns {
		matches, _ := filepath.Glob(c.path(pattern))
		for _, m := range matches {
			if fi, err := os.Stat(m); err == nil && fi.ModTime().After(at) {
				at = fi.ModTime()
			}
		}
	}
	return at
}

func (c *Checker) updates(ctx context.Context, family string) []apitypes.HostCheck {
	switch family {
	case familyDebian:
		return c.aptUpdates(ctx)
	case familyDNF:
		return c.dnfUpdates(ctx)
	case familyArch:
		return c.archUpdates(ctx)
	case familyAlpine:
		return c.apkUpdates(ctx)
	}
	return unknownUpdates("Keelson does not know how this system is updated: it reads Debian, Ubuntu, Fedora, RHEL, Arch and Alpine.", "")
}

var (
	// aptInst is an upgrade of an installed package in a simulated run: a new dependency has no version in brackets.
	aptInst    = regexp.MustCompile(`^Inst (\S+) \[[^\]]*\] \(([^)]*)\)`)
	aptSummary = regexp.MustCompile(`(?m)^\d+ upgraded, \d+ newly installed`)
)

// aptUpdates simulates an upgrade, with new dependencies (a kernel update brings a new package) and without removals.
func (c *Checker) aptUpdates(ctx context.Context) []apitypes.HostCheck {
	const refresh, upgrade = "sudo apt-get update", "sudo apt-get update && sudo apt-get upgrade --with-new-pkgs"
	var res []apitypes.HostCheck
	switch lists := c.newest("var/lib/apt/lists/*Release"); {
	case lists.IsZero():
		res = unknownUpdates("There are no package lists on this machine: what is waiting is not known.", "Run `"+refresh+"` on the machine.")
	default:
		// The list files carry the date the archive published them; apt touches the folders and, where the periodic job
		// runs, its stamp when it fetches.
		refreshed := c.newest("var/lib/apt/lists/*Release", "var/lib/apt/lists", "var/lib/apt/lists/partial", "var/lib/apt/periodic/update-success-stamp")
		out, err := c.Run(ctx, "apt-get", "-s", "-o", "Debug::NoLocking=true", "--with-new-pkgs", "upgrade")
		if err != nil || !aptSummary.MatchString(out) {
			res = unknownUpdates(failed("apt-get", out, err), "")
			break
		}
		p := pending{marked: true}
		for _, line := range strings.Split(out, "\n") {
			if m := aptInst.FindStringSubmatch(line); m != nil {
				p.total++
				if strings.Contains(strings.ToLower(m[2]), "security") {
					p.security = append(p.security, m[1])
				}
			}
		}
		res = []apitypes.HostCheck{c.updateCheck(p, refreshed, "", upgrade, refresh)}
	}
	return append(res, c.autoUpdates())
}

var unattended = regexp.MustCompile(`(?m)^\s*APT::Periodic::Unattended-Upgrade\s+"1"`)

func (c *Checker) autoUpdates() apitypes.HostCheck {
	const title = "Automatic security updates"
	conf, ok, err := c.read("etc/apt/apt.conf.d/20auto-upgrades")
	switch {
	case err != nil:
		return check("auto-updates", title, apitypes.HostCheckUnknown, "The agent may not read the apt configuration.", "")
	case ok && unattended.MatchString(conf):
		return check("auto-updates", title, apitypes.HostCheckOK, "unattended-upgrades is switched on.", "")
	}
	return check("auto-updates", title, apitypes.HostCheckInfo, "Security updates are not installed by themselves: the check above says when some wait.",
		"Install `unattended-upgrades` and run `sudo dpkg-reconfigure -plow unattended-upgrades`.")
}

var dnfPackage = regexp.MustCompile(`^[^\s]+\.(noarch|x86_64|aarch64|i686|ppc64le|s390x|armv7hl|riscv64)$`)

// parseCheckUpdate reads the packages of `dnf check-update`: "name.arch version repository", wrapped onto the next line when
// the name is long, up to the list of obsoleted packages.
func parseCheckUpdate(out string) []string {
	var names []string
	var held []string
	for _, line := range strings.Split(out, "\n") {
		if strings.HasPrefix(line, "Obsoleting") || strings.HasPrefix(line, "Security:") {
			break
		}
		fields := strings.Fields(line)
		if len(held) > 0 && (strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")) {
			fields = append(held, fields...)
		}
		held = nil
		switch {
		case len(fields) == 0 || !dnfPackage.MatchString(fields[0]):
		case len(fields) < 3:
			held = fields
		case len(fields) == 3:
			names = append(names, fields[0][:strings.LastIndexByte(fields[0], '.')])
		}
	}
	return names
}

// dnfUpdates asks dnf from the lists root already fetched: an unprivileged account must be pointed at them.
func (c *Checker) dnfUpdates(ctx context.Context) []apitypes.HostCheck {
	const refresh, upgrade = "sudo dnf makecache", "sudo dnf upgrade --refresh"
	cache := "var/cache/dnf"
	refreshed := c.newest(cache+"/*/repodata/repomd.xml", cache+"/last_makecache")
	if five := c.newest("var/cache/libdnf5/*/repodata/repomd.xml"); five.After(refreshed) {
		cache, refreshed = "var/cache/libdnf5", five
	}
	if refreshed.IsZero() {
		return unknownUpdates("There are no package lists on this machine: what is waiting is not known.", "Run `"+refresh+"` on the machine.")
	}
	argv := []string{"dnf", "-q", "--cacheonly", "--setopt=cachedir=/" + cache, "check-update"}
	// check-update ends with 100 when updates wait, 0 when none does.
	ask := func(extra ...string) ([]string, string, bool) {
		out, err := c.Run(ctx, append(slices.Clip(argv), extra...)...)
		names := parseCheckUpdate(out)
		switch code := exitCode(err); {
		case code == 0 && len(names) == 0, code == 100 && len(names) > 0:
			return names, "", true
		case code == 100:
			return nil, failed("dnf", out, nil), false
		}
		return nil, failed("dnf", out, err), false
	}
	all, why, ok := ask()
	if !ok {
		return unknownUpdates(why, "Run `"+refresh+"` on the machine.")
	}
	p := pending{total: len(all)}
	// CentOS Stream publishes no security advisories: asking would answer "none" whatever waits.
	if ids := c.osRelease(); len(ids) == 0 || ids[0] != "centos" {
		if security, _, ok := ask("--security"); ok {
			p.security, p.marked = security, true
		}
	}
	return []apitypes.HostCheck{c.updateCheck(p, refreshed, "Which of them fix a security problem is not published here.", upgrade, refresh)}
}

var pacmanUpdate = regexp.MustCompile(`^(\S+) \S+ -> \S+`)

// archUpdates runs checkupdates, which fetches the lists into a folder of its own and leaves pacman's alone.
func (c *Checker) archUpdates(ctx context.Context) []apitypes.HostCheck {
	out, err := c.Run(ctx, "checkupdates")
	if errors.Is(err, exec.ErrNotFound) {
		return unknownUpdates("checkupdates is not installed: asking pacman would change its package lists, which the agent does not do.", "Run `sudo pacman -S pacman-contrib` on the machine.")
	}
	p := pending{}
	for _, line := range strings.Split(out, "\n") {
		if pacmanUpdate.MatchString(line) {
			p.total++
		}
	}
	// 2: nothing to update.
	switch code := exitCode(err); {
	case code == 2 && p.total == 0, code == 0 && (p.total > 0 || strings.TrimSpace(out) == ""):
	default:
		return unknownUpdates(failed("checkupdates", out, err), "")
	}
	return []apitypes.HostCheck{c.updateCheck(p, c.Now(), "Arch does not say which of them fix a security problem.", "sudo pacman -Syu", "sudo pacman -Syu")}
}

var apkOutdated = regexp.MustCompile(`^\S+\s+<\s+\S+`)

func (c *Checker) apkUpdates(ctx context.Context) []apitypes.HostCheck {
	const refresh, upgrade = "sudo apk update", "sudo apk upgrade --update-cache"
	if c.newest("var/cache/apk/APKINDEX.*") == (time.Time{}) {
		return unknownUpdates("There are no package lists on this machine: what is waiting is not known.", "Run `"+refresh+"` on the machine.")
	}
	out, err := c.Run(ctx, "apk", "version", "-l", "<")
	if err != nil || !strings.Contains(out, "Installed:") {
		return unknownUpdates(failed("apk", out, err), "")
	}
	p := pending{}
	for _, line := range strings.Split(out, "\n") {
		if apkOutdated.MatchString(line) {
			p.total++
		}
	}
	return []apitypes.HostCheck{c.updateCheck(p, c.newest("var/cache/apk/APKINDEX.*", "var/cache/apk"), "Alpine does not say which of them fix a security problem.", upgrade, refresh)}
}

// ---- restart

const rebootTitle = "Restart needed"

const restartNote = " in a quiet moment: services with a restart policy come back by themselves."

func (c *Checker) reboot(ctx context.Context, family string) apitypes.HostCheck {
	command := "sudo systemctl reboot"
	if family == familyAlpine {
		command = "sudo reboot"
	}
	fix := "Run `" + command + "`" + restartNote
	say := func(st apitypes.HostCheckStatus, detail string) apitypes.HostCheck {
		if st == apitypes.HostCheckOK || st == apitypes.HostCheckUnknown {
			return check("reboot", rebootTitle, st, detail, "")
		}
		return check("reboot", rebootTitle, st, detail, fix)
	}
	if st, detail, ok := c.rebootRequiredFile(); ok {
		return say(st, detail)
	}
	switch family {
	case familyDebian:
		// Without update-notifier or unattended-upgrades nothing writes the file: the installed kernels say the rest.
		if running, newer, _ := c.kernels("boot/vmlinuz-*", "vmlinuz-"); newer != "" {
			return say(apitypes.HostCheckWarn, newKernel(running, newer))
		}
		return say(apitypes.HostCheckOK, "No update is waiting for a restart.")
	case familyDNF:
		return c.needsRestarting(ctx, say)
	case familyArch:
		return replacedKernel(say)(c.kernels("usr/lib/modules/*/vmlinuz", ""))
	case familyAlpine:
		return replacedKernel(say)(c.kernels("lib/modules/*/modules.order", ""))
	}
	return say(apitypes.HostCheckUnknown, "Keelson does not know how this system says it needs a restart.")
}

// rebootRequiredFile is what Debian and Ubuntu leave after an update that needs a restart. It is a warning when the kernel or
// a library everything runs on brought it, or when nothing says what did.
func (c *Checker) rebootRequiredFile() (apitypes.HostCheckStatus, string, bool) {
	var fi os.FileInfo
	for _, p := range []string{"run/reboot-required", "var/run/reboot-required"} {
		if info, err := os.Stat(c.path(p)); err == nil {
			fi = info
			break
		}
	}
	if fi == nil {
		return "", "", false
	}
	detail := "An update is waiting for a restart of the machine."
	if days := int(c.Now().Sub(fi.ModTime()).Hours() / 24); days >= 1 {
		detail = fmt.Sprintf("An update has been waiting %d day%s for a restart: until then the old kernel or libraries run, with what the update fixes.", days, plural(days))
	}
	pkgs, ok, _ := c.read("run/reboot-required.pkgs")
	if !ok {
		pkgs, _, _ = c.read("var/run/reboot-required.pkgs")
	}
	names := strings.Fields(pkgs)
	if len(names) == 0 {
		return apitypes.HostCheckWarn, detail, true
	}
	slices.Sort(names)
	names = slices.Compact(names)
	st := apitypes.HostCheckInfo
	if slices.ContainsFunc(names, core) {
		st = apitypes.HostCheckWarn
	}
	return st, detail + " Packages: " + some(names) + ".", true
}

// core is a kernel, its firmware, or a library or service that runs since boot and gets security updates.
func core(pkg string) bool {
	for _, prefix := range []string{"linux-", "libc6", "libssl", "openssl", "systemd", "dbus", "libgnutls", "intel-microcode", "amd64-microcode"} {
		if strings.HasPrefix(pkg, prefix) {
			return true
		}
	}
	return false
}

var restartItem = regexp.MustCompile(`(?m)^\s*\* (\S+)`)

// needsRestarting asks dnf's needs-restarting: 1 when a restart is needed, 0 when not.
func (c *Checker) needsRestarting(ctx context.Context, say func(apitypes.HostCheckStatus, string) apitypes.HostCheck) apitypes.HostCheck {
	out, err := c.Run(ctx, "needs-restarting", "-r")
	lower := strings.ToLower(out)
	switch code := exitCode(err); {
	case code == 1 && strings.Contains(lower, "reboot is required"):
		detail := "Core libraries or services were updated since the machine started."
		var names []string
		for _, m := range restartItem.FindAllStringSubmatch(out, -1) {
			names = append(names, m[1])
		}
		if len(names) > 0 {
			detail += " Packages: " + some(names) + "."
		}
		return say(apitypes.HostCheckWarn, detail)
	case code == 0 && (strings.Contains(lower, "should not be necessary") || strings.Contains(lower, "no core libraries")):
		return say(apitypes.HostCheckOK, "No update is waiting for a restart.")
	}
	running, newer, _ := c.kernels("usr/lib/modules/*/vmlinuz", "")
	if newer != "" {
		return say(apitypes.HostCheckWarn, newKernel(running, newer))
	}
	return say(apitypes.HostCheckUnknown, failed("needs-restarting", out, err)+" Whether updated libraries need a restart is not known. It is in the dnf-utils package.")
}

func newKernel(running, newer string) string {
	return fmt.Sprintf("The machine runs kernel %s and %s is installed: until a restart the old one runs, with what the update fixes.", running, newer)
}

// replacedKernel judges a system that removes the old kernel's modules on upgrade.
func replacedKernel(say func(apitypes.HostCheckStatus, string) apitypes.HostCheck) func(running, newer string, installed []string) apitypes.HostCheck {
	return func(running, newer string, installed []string) apitypes.HostCheck {
		switch {
		case running == "" || len(installed) == 0:
			return say(apitypes.HostCheckUnknown, "The agent cannot compare the running kernel with an installed one.")
		case !slices.Contains(installed, running):
			return say(apitypes.HostCheckWarn, fmt.Sprintf("The running kernel %s is not installed any more: until a restart it runs without its modules and without what the update fixes.", running))
		case newer != "":
			return say(apitypes.HostCheckWarn, newKernel(running, newer))
		}
		return say(apitypes.HostCheckOK, "The running kernel is the one installed.")
	}
}

// kernels is the running kernel, the installed ones found by pattern (the version is the file's name without prefix, or its
// folder's name), and the newest installed one of the running kernel's flavour when it is later than the running one.
func (c *Checker) kernels(pattern, prefix string) (running, newer string, installed []string) {
	text, _, _ := c.read("proc/sys/kernel/osrelease")
	running = strings.TrimSpace(text)
	matches, _ := filepath.Glob(c.path(pattern))
	for _, m := range matches {
		if prefix == "" {
			installed = append(installed, filepath.Base(filepath.Dir(m)))
		} else {
			installed = append(installed, strings.TrimPrefix(filepath.Base(m), prefix))
		}
	}
	if running == "" {
		return running, "", installed
	}
	best := running
	for _, v := range installed {
		if flavour(v) == flavour(running) && compareVersions(v, best) > 0 {
			best = v
		}
	}
	if best != running {
		newer = best
	}
	return running, newer, installed
}

var versionToken = regexp.MustCompile(`[0-9]+|[A-Za-z]+`)

// flavour is the words of a kernel version ("cloud amd", "lts", "el x"): only kernels of one flavour replace each other.
func flavour(v string) string {
	var words []string
	for _, t := range versionToken.FindAllString(v, -1) {
		if t[0] > '9' {
			words = append(words, t)
		}
	}
	return strings.Join(words, " ")
}

// compareVersions compares versions part by part: numbers by value, a number after a word, the longer one when all else is
// equal (as rpm and dpkg do for what kernels are called).
func compareVersions(a, b string) int {
	x, y := versionToken.FindAllString(a, -1), versionToken.FindAllString(b, -1)
	for i := range min(len(x), len(y)) {
		n, errX := strconv.ParseUint(x[i], 10, 64)
		m, errY := strconv.ParseUint(y[i], 10, 64)
		var c int
		switch {
		case errX == nil && errY == nil:
			c = cmp.Compare(n, m)
		case errX == nil:
			c = 1
		case errY == nil:
			c = -1
		default:
			c = strings.Compare(x[i], y[i])
		}
		if c != 0 {
			return c
		}
	}
	return cmp.Compare(len(x), len(y))
}
