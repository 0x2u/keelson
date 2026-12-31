package install

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/restart"
)

func TestRestartHostObeysOneFreshRequestOnce(t *testing.T) {
	now := time.Date(2026, 1, 2, 3, 0, 0, 0, time.UTC)
	request := func(at time.Time) []byte { b, _ := json.Marshal(restart.Request{RequestedAt: at}); return b }
	for name, c := range map[string]struct {
		body []byte
		why  string
	}{
		"fresh":       {request(now.Add(-time.Second)), ""},
		"old":         {request(now.Add(-time.Hour)), "not from now"},
		"from later":  {request(now.Add(time.Hour)), "not from now"},
		"not JSON":    {[]byte("reboot"), "not valid"},
		"no date":     {[]byte("{}"), "not from now"},
		"a huge file": {[]byte(strings.Repeat(" ", 5<<10)), "too large"},
	} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t)
			r.install()
			p := Paths{r.root}
			if err := os.WriteFile(p.RestartRequest(), c.body, 0o644); err != nil {
				t.Fatal(err)
			}
			r.sys.ctl = nil
			run := func() error {
				return RestartHost(RestartOptions{Root: r.root, Sys: r.sys, Now: func() time.Time { return now }})
			}
			err := run()
			if c.why == "" && err != nil || c.why != "" && (err == nil || !strings.Contains(err.Error(), c.why)) {
				t.Fatalf("got %v, want %q", err, c.why)
			}
			if fileExists(p.RestartRequest()) {
				t.Error("the request is still there: the machine would restart again")
			}
			if err := run(); err != nil {
				t.Errorf("with no request: %v", err)
			}
			want := 0
			if c.why == "" {
				want = 1
			}
			if n := restarts(r); n != want {
				t.Errorf("restarted %d times, want %d", n, want)
			}
		})
	}
}

func restarts(r *rig) int {
	n := 0
	for _, c := range r.sys.ctl {
		if strings.Join(c, " ") == "reboot" {
			n++
		}
	}
	return n
}

func TestRestartHostDoesNotFollowALinkNorRestartWhenItCannotDelete(t *testing.T) {
	r := newRig(t)
	r.install()
	p := Paths{r.root}
	body, _ := json.Marshal(restart.Request{RequestedAt: time.Now()})
	target := filepath.Join(t.TempDir(), "target")
	if err := os.WriteFile(target, body, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, p.RestartRequest()); err != nil {
		t.Fatal(err)
	}
	if err := RestartHost(RestartOptions{Root: r.root, Sys: r.sys}); err == nil || !fileExists(target) {
		t.Errorf("a link was followed: %v", err)
	}
	if os.Geteuid() != 0 {
		if err := os.WriteFile(p.RestartRequest(), body, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(p.RestartDir(), 0o500); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chmod(p.RestartDir(), 0o750) })
		if err := RestartHost(RestartOptions{Root: r.root, Sys: r.sys}); err == nil {
			t.Error("a request that cannot be deleted was obeyed")
		}
	}
	if restarts(r) != 0 {
		t.Error("the machine was restarted")
	}
}

// An upgrade from a version without the restart, undone, leaves no unit that runs a command that version does not have, and
// keeps the ones it had.
func TestAnUndoneUpgradeDropsOnlyTheNewUnits(t *testing.T) {
	r := newRig(t)
	r.install()
	p := Paths{r.root}
	path, service := p.at("etc/systemd/system/"+restart.PathUnit), p.at("etc/systemd/system/"+restart.ServiceUnit)
	for _, f := range []string{path, service} {
		if err := os.Remove(f); err != nil {
			t.Fatal(err)
		}
	}
	r.sys.ctl = nil
	r.opts.HealthCheck = func(string, []byte, Leaf) error { return errors.New("no answer") }
	if _, err := Install(context.Background(), r.opts); err == nil {
		t.Fatal("the upgrade was accepted")
	}
	if fileExists(path) || fileExists(service) {
		t.Error("the units of the new version are still there")
	}
	if !fileExists(p.HostPathUnit()) || !fileExists(p.HostTimerUnit()) || !fileExists(p.HostServiceUnit()) {
		t.Error("the units of the previous version are gone")
	}
	if slices.ContainsFunc(r.sys.ctl, func(c []string) bool { return c[0] == "disable" && slices.Contains(c, hostPath) }) {
		t.Error("a unit of the previous version was turned off")
	}
}

func TestUninstallRemovesTheRestartUnits(t *testing.T) {
	r := newRig(t)
	r.install()
	p := Paths{r.root}
	if err := os.WriteFile(p.RestartRequest(), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Uninstall(r.opts, UninstallOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{p.at("etc/systemd/system/" + restart.PathUnit), p.at("etc/systemd/system/" + restart.ServiceUnit), p.RestartRequest()} {
		if fileExists(f) {
			t.Errorf("%s is still there", f)
		}
	}
}
