package install

import (
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/credentials"
	"github.com/0x2u/keelson/agent/internal/restart"
)

// What only root can do for an installed agent, which runs without privileges: writing the files under /etc/keelson that
// a rotation of the credentials made out of date, and renewing the server certificate with the CA key. It is `keelson-agent
// sync-host`, started by systemd when the agent records a rotation and once a day.
const (
	hostService = "keelson-agent-host.service"
	hostPath    = "keelson-agent-host.path"
	hostTimer   = "keelson-agent-host.timer"
)

func (p Paths) HostServiceUnit() string { return p.at("etc/systemd/system/" + hostService) }
func (p Paths) HostPathUnit() string    { return p.at("etc/systemd/system/" + hostPath) }
func (p Paths) HostTimerUnit() string   { return p.at("etc/systemd/system/" + hostTimer) }

func (p Paths) hostUnits() []string {
	return []string{p.HostPathUnit(), p.HostTimerUnit(), p.HostServiceUnit(),
		p.at("etc/systemd/system/" + restart.PathUnit), p.at("etc/systemd/system/" + restart.ServiceUnit)}
}

// presentHostUnits are those of them that are installed.
func (p Paths) presentHostUnits() []string {
	return slices.DeleteFunc(p.hostUnits(), func(f string) bool { return !fileExists(f) })
}

// watchingUnits are what systemd keeps active; each starts a service.
var watchingUnits = []string{hostPath, hostTimer, restart.PathUnit}

const unitHeader = "# Managed by keelson-agent install: changes may be overwritten when the agent is upgraded.\n"

func renderHostUnits() map[string]string {
	return map[string]string{
		hostService: unitHeader + `[Unit]
Description=Keelson agent: credential files and server certificate
Documentation=https://github.com/0x2u/keelson

[Service]
Type=oneshot
User=root
ExecStart=/usr/local/bin/keelson-agent sync-host
`,
		hostPath: unitHeader + `[Unit]
Description=Keelson agent credential rotations
Documentation=https://github.com/0x2u/keelson

[Path]
PathChanged=/var/lib/keelson/` + credentials.FileName + `
Unit=` + hostService + `

[Install]
WantedBy=multi-user.target
`,
		hostTimer: unitHeader + `[Unit]
Description=Keelson agent certificate renewal
Documentation=https://github.com/0x2u/keelson

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=true
Unit=` + hostService + `

[Install]
WantedBy=timers.target
`,
		restart.ServiceUnit: unitHeader + `[Unit]
Description=Keelson agent: restart of the server
Documentation=https://github.com/0x2u/keelson

[Service]
Type=oneshot
User=root
ExecStart=/usr/local/bin/keelson-agent restart-host
`,
		restart.PathUnit: unitHeader + `[Unit]
Description=Keelson agent restart requests
Documentation=https://github.com/0x2u/keelson

[Path]
PathExists=/var/lib/keelson/` + restart.Dir + `/` + restart.RequestName + `
Unit=` + restart.ServiceUnit + `

[Install]
WantedBy=multi-user.target
`,
	}
}

// ensureHostUnits writes the units (loaded by the daemon-reload that follows; enableHostUnits turns them on) and the
// directory the agent leaves its restart requests in.
func ensureHostUnits(sys System, p Paths) error {
	if err := mkdir(sys, p.RestartDir(), 0o750, ServiceUser, ServiceUser); err != nil {
		return err
	}
	for name, content := range renderHostUnits() {
		if err := put(sys, p.at("etc/systemd/system/"+name), []byte(content), 0o644, "", ""); err != nil {
			return err
		}
	}
	return nil
}

// enableHostUnits starts watching. Like the updater, a failure is not the install's: the agent runs.
func enableHostUnits(sys System, log func(string, ...any)) error {
	if err := sys.Systemctl(append([]string{"enable", "--now"}, watchingUnits...)...); err != nil {
		log("could not start %s: %v. The agent works; until they run, the files under /etc/keelson are not updated after a rotation, the server certificate is not renewed and the server cannot be restarted from the dashboard", strings.Join(watchingUnits, ", "), err)
		return err
	}
	return nil
}

// dropHostUnits removes, when an upgrade is undone, the units the previous version did not have: it lacks the command they
// run.
func dropHostUnits(sys System, p Paths, had []string) {
	for _, f := range p.hostUnits() {
		if slices.Contains(had, f) {
			continue
		}
		if slices.Contains(watchingUnits, filepath.Base(f)) {
			_ = sys.Systemctl("disable", "--now", filepath.Base(f))
		}
		_ = os.Remove(f)
	}
}

// SyncOptions are for SyncHost. Sys, Now and Log may be nil.
type SyncOptions struct {
	Root string
	Sys  System
	Now  func() time.Time
	Log  func(format string, args ...any)
}

// SyncHost writes the credentials in force into the files under /etc/keelson and renews the server certificate when it is
// near its end. Both are safe to repeat, and each is done whatever becomes of the other.
func SyncHost(o SyncOptions) error {
	if o.Sys == nil {
		o.Sys = HostSystem()
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = func(string, ...any) {}
	}
	p := Paths{rootOrSlash(o.Root)}
	return errors.Join(syncCredentials(o.Sys, p, o.Log), renewServerCert(o.Sys, p, o.Now(), o.Log))
}

// syncCredentials makes the token, deploy-secret and relay.json say what the agent accepts after a rotation: they are
// what `sudo cat` shows, what a later install hands out and what a previous version of the agent would read.
func syncCredentials(sys System, p Paths, log func(string, ...any)) error {
	st, err := credentials.Load(filepath.Join(p.DataDir(), credentials.FileName))
	if err != nil || st.RotationID == "" {
		return err
	}
	read := func(path string) (string, error) {
		b, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			return "", nil
		}
		return strings.TrimSpace(string(b)), err
	}
	var base credentials.Set
	if base.Token, err = read(p.Token()); err != nil {
		return err
	}
	if base.DeploySecret, err = read(p.DeploySecret()); err != nil {
		return err
	}
	var relay map[string]any
	if b, err := os.ReadFile(p.Relay()); err == nil {
		if err := json.Unmarshal(b, &relay); err != nil {
			return fmt.Errorf("%s: %w", p.Relay(), err)
		}
		base.RelayCredential, _ = relay["credential"].(string)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	now := st.Effective(base)
	for _, f := range []struct{ path, was, is string }{{p.Token(), base.Token, now.Token}, {p.DeploySecret(), base.DeploySecret, now.DeploySecret}} {
		if f.was == f.is {
			continue
		}
		if err := put(sys, f.path, []byte(f.is+"\n"), 0o640, "root", ServiceUser); err != nil {
			return err
		}
		log("updated %s", f.path)
	}
	if now.RelayCredential != base.RelayCredential {
		relay["credential"] = now.RelayCredential
		b, err := json.MarshalIndent(relay, "", "  ")
		if err != nil {
			return err
		}
		if err := put(sys, p.Relay(), append(b, '\n'), 0o640, "root", ServiceUser); err != nil {
			return err
		}
		log("updated %s", p.Relay())
	}
	return nil
}

// renewServerCert reissues a server certificate that ends within renewBefore, for the same names and the same key, so
// that the one file is replaced at once and the running agent picks it up. It needs the CA key: an operator who keeps it
// elsewhere renews by hand, and the dashboard warns in time.
func renewServerCert(sys System, p Paths, now time.Time, log func(string, ...any)) error {
	certPEM, err := os.ReadFile(p.ServerCert())
	if errors.Is(err, os.ErrNotExist) {
		return nil // a server that connects out has none
	}
	if err != nil {
		return err
	}
	old, err := parseCert(certPEM)
	if err != nil {
		return fmt.Errorf("%s: %w", p.ServerCert(), err)
	}
	if now.Add(renewBefore).Before(old.NotAfter) {
		return nil
	}
	ends := old.NotAfter.UTC().Format("2006-01-02")
	caPEM, err := os.ReadFile(p.CACert())
	if err != nil {
		return err
	}
	caKeyPEM, err := os.ReadFile(p.CAKey())
	if errors.Is(err, os.ErrNotExist) {
		log("the server certificate ends on %s and cannot be renewed: the CA key (%s) is not on this server", ends, p.CAKey())
		return nil
	}
	if err != nil {
		return err
	}
	ca, err := LoadCA(caPEM, caKeyPEM)
	if err != nil {
		return fmt.Errorf("the certificate authority: %w", err)
	}
	keyPEM, err := os.ReadFile(p.ServerKey())
	if err != nil {
		return err
	}
	key, err := parseKey(keyPEM)
	if err != nil {
		return fmt.Errorf("%s: %w", p.ServerKey(), err)
	}
	tpl := serverTemplate()
	tpl.DNSNames, tpl.IPAddresses = old.DNSNames, old.IPAddresses
	der, err := ca.sign(tpl, &key.PublicKey, now)
	if err != nil {
		return err
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		return err
	}
	if !leaf.NotAfter.After(old.NotAfter) {
		// Capped by the authority's own end: only a new installation gets further.
		log("the server certificate ends on %s with its authority and cannot be renewed: uninstall the agent with --purge and set it up again", ends)
		return nil
	}
	if err := put(sys, p.ServerCert(), encodeCert(der), 0o644, "root", ServiceUser); err != nil {
		return err
	}
	log("renewed the server certificate: it now ends on %s", leaf.NotAfter.UTC().Format("2006-01-02"))
	return nil
}
