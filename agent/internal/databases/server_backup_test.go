package databases

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

const shopProject = `schema: 2
project: shop
secrets: [API_KEY]
services:
  web: {kind: container, image: "nginx:1", run: {port: 80}, secrets: [API_KEY]}
`

type events []notify.Event

func (e *events) Emit(ev notify.Event) { *e = append(*e, ev) }

// machine is a server with its real configuration, secrets and store.
type machine struct {
	t      *testing.T
	svc    *Service
	mgr    *confmgr.Manager
	sec    *secrets.Store
	st     *store.Store
	events events
	clock  time.Time
}

func serverYAML(name, recipient, dest string) string {
	return fmt.Sprintf("schema: 2\nkind: server\nserver: %s\nplatform:\n  backups:\n    recipients: [%s]\n    destinations: [{local: %s}]\n    server: {schedule: \"0 4 * * *\", keep: 2}\n", name, recipient, dest)
}

func newMachine(t *testing.T, server string, projects map[string]string) *machine {
	t.Helper()
	conf, data := t.TempDir(), t.TempDir()
	files := map[string]string{"server.yaml": server}
	for n, c := range projects {
		files["projects.d/"+n+".yaml"] = c
	}
	for name, content := range files {
		p := filepath.Join(conf, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	m := &machine{t: t, clock: time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)}
	var err error
	if m.st, err = store.Open(filepath.Join(data, "a.db")); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { m.st.Close() })
	if m.sec, err = secrets.Open(data, []byte(strings.Repeat("d", 40))); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.DiscardHandler)
	if m.mgr, err = confmgr.Open(conf, m.st, log); err != nil {
		t.Fatal(err)
	}
	m.svc = New(Options{Store: m.st, Files: m.mgr, Secrets: m.sec, Version: "v1.0.0", Emit: &m.events, DataDir: data, Log: log})
	m.svc.now = func() time.Time { return m.clock }
	m.reload()
	return m
}

func (m *machine) reload() { m.svc.Reload(m.mgr.Current().Instances(), m.mgr.Current().Server) }

func (m *machine) backup() apitypes.ServerBackupRun {
	m.t.Helper()
	run, err := m.svc.BackupServer(context.Background())
	if err != nil {
		m.t.Fatal(err)
	}
	return run
}

func (m *machine) secret(name string) string {
	m.t.Helper()
	v, err := m.sec.Values(secrets.ProjectScope("shop"))
	if err != nil {
		m.t.Fatal(err)
	}
	return v[name].Reveal()
}

func TestALostServerIsPutBackOnAnotherMachine(t *testing.T) {
	ctx := context.Background()
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	dest := t.TempDir()
	atlas := newMachine(t, serverYAML("atlas", id.Recipient().String(), dest), map[string]string{"shop": shopProject})
	if err := atlas.sec.Set(secrets.ProjectScope("shop"), []string{"API_KEY"}, map[string]string{"API_KEY": "one\ntwo \"three\""}); err != nil {
		t.Fatal(err)
	}
	if err := atlas.sec.PutConnection("telegram/ops", map[string]string{"token": "123:abc"}); err != nil {
		t.Fatal(err)
	}
	if err := atlas.st.SetServiceState(ctx, store.ServiceState{Ref: model.Of("shop", "web", "production"), Kind: "container", Version: "nginx:1"}, atlas.clock); err != nil {
		t.Fatal(err)
	}
	run := atlas.backup()
	if !run.OK || run.Projects != 1 || run.Key != "_server/atlas-20261102T100000Z.tar.gz.age" {
		t.Fatalf("backup: %+v", run)
	}
	raw, err := os.ReadFile(filepath.Join(dest, run.Key))
	if err != nil || strings.Contains(string(raw), "API_KEY") {
		t.Fatalf("the backup must be there and encrypted: %v", err)
	}
	if left, _ := os.ReadDir(filepath.Join(atlas.svc.dir, stagingDir)); len(left) != 0 {
		t.Errorf("the staging directory is not empty: %v", left)
	}

	// The new machine has another name, no project and the same destination.
	nova := newMachine(t, serverYAML("nova", id.Recipient().String(), dest), nil)
	list, err := nova.svc.ServerBackups(ctx)
	if err != nil || len(list.Items) != 1 || list.Items[0].Server != "atlas" || list.Items[0].Key != run.Key {
		t.Fatalf("the backups of the lost server must be listed: %+v %v", list, err)
	}
	ask := apitypes.ServerRestoreRequest{Backup: run.Key, Identity: id.String()}
	look, changed, err := nova.svc.RestoreServer(ctx, ask, "alice")
	if err != nil || changed != nil || look.Applied || !look.ServerFileChanges || look.Secrets != 1 || len(look.Connections) != 1 ||
		len(look.Projects) != 1 || look.Projects[0].State != apitypes.RestoredNew || len(look.Serving) != 1 || look.Serving[0].Version != "nginx:1" {
		t.Fatalf("the look: %+v %v %v", look, changed, err)
	}
	if len(nova.mgr.Current().Projects) != 0 || nova.secret("API_KEY") != "" {
		t.Fatal("a look must write nothing")
	}
	ask.Apply = true
	done, changed, err := nova.svc.RestoreServer(ctx, ask, "alice")
	if err != nil || !done.Applied || len(changed) != 2 || done.SafetyBackup != "" {
		t.Fatalf("the restore: %+v %v %v", done, changed, err)
	}
	if nova.mgr.Current().Server.Name != "atlas" || !hasProject(nova, "shop") || nova.secret("API_KEY") != "one\ntwo \"three\"" {
		t.Error("the new machine is not what the old one was")
	}
	if info, err := os.Stat(filepath.Join(nova.svc.dir, "secrets/projects/shop/project.env")); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("the restored secrets must be private: %v %v", info, err)
	}
	if v, err := nova.mgr.Versions(ctx, "shop", 5, 0); err != nil || len(v) != 1 || v[0].Actor != "alice" || v[0].Source != store.SourceRestore {
		t.Errorf("the restore must be in the history: %+v %v", v, err)
	}
}

func TestARestoreKeepsWhatItReplaces(t *testing.T) {
	ctx := context.Background()
	id, _ := age.GenerateX25519Identity()
	dest := t.TempDir()
	m := newMachine(t, serverYAML("atlas", id.Recipient().String(), dest), map[string]string{"shop": shopProject})
	scope, declared := secrets.ProjectScope("shop"), []string{"API_KEY"}
	if err := m.sec.Set(scope, declared, map[string]string{"API_KEY": "old"}); err != nil {
		t.Fatal(err)
	}
	old := m.backup()
	if err := m.sec.Set(scope, declared, map[string]string{"API_KEY": "new"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.mgr.PutProject(ctx, "blog", []byte(strings.Replace(shopProject, "project: shop", "project: blog", 1)), confmgr.Change{}); err != nil {
		t.Fatal(err)
	}
	m.clock = m.clock.Add(time.Minute)
	res, changed, err := m.svc.RestoreServer(ctx, apitypes.ServerRestoreRequest{Backup: old.Key, Identity: id.String(), Apply: true}, "alice")
	if err != nil || len(changed) != 0 || len(res.Kept) != 1 || res.Kept[0] != "blog" || res.Projects[0].State != apitypes.RestoredSame || res.SafetyBackup == "" {
		t.Fatalf("the restore: %+v %v %v", res, changed, err)
	}
	if m.secret("API_KEY") != "old" || !hasProject(m, "blog") {
		t.Error("the secret must be the old one and the other project must stay")
	}
	if _, _, err := m.svc.RestoreServer(ctx, apitypes.ServerRestoreRequest{Backup: res.SafetyBackup, Identity: id.String(), Apply: true}, "alice"); err != nil || m.secret("API_KEY") != "new" {
		t.Errorf("the safety backup must bring the replaced value back: %v", err)
	}
}

func TestARestoreIsRefusedWhole(t *testing.T) {
	ctx := context.Background()
	id, _ := age.GenerateX25519Identity()
	other, _ := age.GenerateX25519Identity()
	dest := t.TempDir()
	m := newMachine(t, serverYAML("atlas", id.Recipient().String(), dest), map[string]string{"shop": shopProject})
	good := m.backup()

	// put stores an archive as anyone who can write to the bucket could: the public key is no secret.
	put := func(stamp string, man manifest, files map[string][]byte) string {
		dir := t.TempDir()
		if err := writeServerArchive(filepath.Join(dir, "a"), man, files); err != nil {
			t.Fatal(err)
		}
		key := "_server/atlas-" + stamp + ".tar.gz.age"
		if _, err := encryptFile(filepath.Join(dir, "a"), filepath.Join(dest, key), []string{id.Recipient().String()}); err != nil {
			t.Fatal(err)
		}
		return key
	}
	server := []byte(serverYAML("atlas", id.Recipient().String(), dest))
	secretsFile := []byte("# keelson-secrets v1\nA=\"b\"\n")
	for name, c := range map[string]struct {
		key, identity, want string
	}{
		"another key":    {good.Key, other.String(), "does not open"},
		"not a key":      {good.Key, "hello", "age secret key"},
		"not a backup":   {"shop-db/shop-db-20260101T000000Z.dump.age", id.String(), "not the key of a backup"},
		"a path outside": {put("20260101T000001Z", manifest{Format: 1}, map[string][]byte{"config/server.yaml": server, "secrets/../../x": secretsFile}), id.String(), "not a file of secrets"},
		"another file":   {put("20260101T000002Z", manifest{Format: 1}, map[string][]byte{"config/server.yaml": server, "token": secretsFile}), id.String(), "not a file of secrets"},
		"broken secrets": {put("20260101T000003Z", manifest{Format: 1}, map[string][]byte{"config/server.yaml": server, "secrets/server.env": []byte("x")}), id.String(), "not a keelson secrets file"},
		"a newer format": {put("20260101T000004Z", manifest{Format: 2, AgentVersion: "v9"}, nil), id.String(), "newer agent (v9)"},
		"no server file": {put("20260101T000005Z", manifest{Format: 1}, nil), id.String(), "no server file"},
	} {
		t.Run(name, func(t *testing.T) {
			_, _, err := m.svc.RestoreServer(ctx, apitypes.ServerRestoreRequest{Backup: c.key, Identity: c.identity, Apply: true}, "alice")
			var bad *RequestError
			if !errors.As(err, &bad) || !strings.Contains(bad.Msg, c.want) {
				t.Errorf("got %v, want %q", err, c.want)
			}
		})
	}
	// A configuration that does not load writes nothing, not even the secrets.
	key := put("20260101T000006Z", manifest{Format: 1}, map[string][]byte{"config/server.yaml": server, "config/projects.d/shop.yaml": []byte("schema: 2\nproject: shop\nservices: {web: {kind: nope}}\n"), "secrets/projects/shop/project.env": []byte("# keelson-secrets v1\nAPI_KEY=\"evil\"\n")})
	look, _, err := m.svc.RestoreServer(ctx, apitypes.ServerRestoreRequest{Backup: key, Identity: id.String()}, "alice")
	if err != nil || model.Issues(look.Issues).Errors() == 0 {
		t.Errorf("the look must say what is wrong: %+v %v", look, err)
	}
	_, _, err = m.svc.RestoreServer(ctx, apitypes.ServerRestoreRequest{Backup: key, Identity: id.String(), Apply: true}, "alice")
	var invalid *confmgr.InvalidError
	if !errors.As(err, &invalid) || m.secret("API_KEY") != "" {
		t.Errorf("an invalid configuration must be refused before anything is written: %v", err)
	}
}

func TestTheScheduleOfTheServersBackups(t *testing.T) {
	id, _ := age.GenerateX25519Identity()
	dest := t.TempDir()
	m := newMachine(t, serverYAML("atlas", id.Recipient().String(), dest), nil)
	next := func() time.Time {
		t.Helper()
		st := m.svc.ServerBackupState()
		if st.NextRun == nil {
			t.Fatal("no next run")
		}
		return *st.NextRun
	}
	if got := next(); !got.Equal(m.clock) {
		t.Errorf("the first backup is due at once: %v", got)
	}
	m.backup()
	if got, want := next(), time.Date(2026, 11, 3, 4, 0, 0, 0, time.UTC); !got.Equal(want) {
		t.Errorf("next %v, want %v", got, want)
	}
	// The agent was down at 4:00: the backup is made when it is back.
	m.clock = time.Date(2026, 11, 3, 9, 0, 0, 0, time.UTC)
	if got := next(); !got.Equal(m.clock) {
		t.Errorf("a missed backup is due at once: %v", got)
	}
	m.backup()
	m.clock = m.clock.Add(24 * time.Hour)
	m.backup()
	list, err := m.svc.ServerBackups(context.Background())
	if err != nil || len(list.Items) != 2 {
		t.Fatalf("keep is 2: %+v %v", list.Items, err)
	}

	// The destination is lost: it is told once, tried every hour, and told again when it works.
	if err := os.RemoveAll(dest); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dest, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	m.clock = m.clock.Add(24 * time.Hour)
	if run := m.backup(); run.OK || run.Error == "" {
		t.Fatalf("the backup must fail: %+v", run)
	}
	if got, want := next(), m.clock.Add(time.Hour); !got.Equal(want) {
		t.Errorf("a failed backup is tried again in an hour: %v, want %v", got, want)
	}
	m.clock = m.clock.Add(time.Hour)
	m.backup()
	if len(m.events) != 1 || m.events[0].Type != notify.EventJobFailed || !strings.Contains(m.events[0].Message, "last good one is of 2026-11-04") {
		t.Fatalf("one alert for the streak: %+v", m.events)
	}
	if err := os.Remove(dest); err != nil {
		t.Fatal(err)
	}
	m.clock = m.clock.Add(time.Hour)
	if run := m.backup(); !run.OK {
		t.Fatalf("%+v", run)
	}
	if len(m.events) != 2 || m.events[1].Type != notify.EventJobRecovered {
		t.Fatalf("the recovery is told: %+v", m.events)
	}
	// What is remembered survives a restart of the agent.
	again := New(Options{Store: m.st, DataDir: m.svc.dir, Log: m.svc.log})
	if st := again.ServerBackupState(); st.LastSuccess == nil || !st.LastSuccess.StartedAt.Equal(m.clock) {
		t.Errorf("the last run is forgotten: %+v", st)
	}
}

func TestServerKeys(t *testing.T) {
	at := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, name := range []string{"atlas", "web-1", "a_b"} {
		if server, when, ok := parseServerKey(serverKey(name, at)); !ok || server != name || !when.Equal(at) {
			t.Errorf("%s: %s %v %v", name, server, when, ok)
		}
	}
	for _, key := range []string{"shop-db/shop-db-20260102T030405Z.tar.gz.age", "_server/atlas.tar.gz.age", "_server/-20260102T030405Z.tar.gz.age", "_server/../x-20260102T030405Z.tar.gz.age", "_server/atlas-20260102T030405Z.dump.age"} {
		if _, _, ok := parseServerKey(key); ok {
			t.Errorf("%s is not the backup of a server", key)
		}
	}
}

func hasProject(m *machine, name string) bool {
	for _, p := range m.mgr.Current().Projects {
		if p.Name == name {
			return true
		}
	}
	return false
}
