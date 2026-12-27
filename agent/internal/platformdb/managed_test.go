package platformdb

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// ---- names ----

func TestIdentifierIsTheBaseOfTheReference(t *testing.T) {
	for ref, want := range map[model.Ref]string{
		model.Of("shop", "db", "production"): "shop-db",
		model.Of("shop", "db", "staging"):    "shop-db-staging",
		model.Of("a", "b_c", "pr-12"):        "a-b_c-pr-12",
	} {
		if got, err := Identifier(ref); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", ref, got, err, want)
		}
	}
}

func TestIdentifierFitsPostgresAndKeepsLongNamesApart(t *testing.T) {
	long := strings.Repeat("x", 60)
	a, err := Identifier(model.Of(long, "database-one", "production"))
	if err != nil {
		t.Fatal(err)
	}
	b, _ := Identifier(model.Of(long, "database-two", "production"))
	if len(a) != 63 || len(b) != 63 || a == b {
		t.Errorf("%q (%d) and %q (%d) must both be 63 bytes and differ", a, len(a), b, len(b))
	}
	again, _ := Identifier(model.Of(long, "database-one", "production"))
	if again != a {
		t.Error("the name of a long reference is not stable")
	}
}

func TestIdentifierRefusesWhatPostgresReserves(t *testing.T) {
	var re *RequestError
	if _, err := Identifier(model.Of("pg_stats", "db", "production")); !errors.As(err, &re) {
		t.Errorf("a role named pg_... must be refused: %v", err)
	}
}

// ---- the managed databases of the projects ----

func databaseInstance(ref model.Ref, spec *model.Database) model.Instance {
	return model.Instance{Ref: ref, Service: &model.Service{Name: ref.Service, Kind: "database", Spec: spec}}
}

var shopDB = model.Of("shop", "db", "production")

func TestReloadKeepsOnlyManagedPostgresDatabases(t *testing.T) {
	m := New(Options{})
	m.Reload([]model.Instance{
		databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true}),
		databaseInstance(model.Of("shop", "ext", "production"), &model.Database{Engine: "postgres", Host: "db.example.com"}),
		databaseInstance(model.Of("shop", "lite", "production"), &model.Database{Engine: "sqlite", Volume: "data", Path: "/a.db"}),
		{Ref: model.Of("shop", "web", "production"), Service: &model.Service{Name: "web", Kind: "container", Spec: &model.Container{}}},
	}, nil)
	if got := m.current().managed; len(got) != 1 || got[0] != shopDB {
		t.Errorf("managed: %v", got)
	}
}

func TestReconcileDoesNothingWithoutAManagedDatabase(t *testing.T) {
	// No engine: a server that never asked for a managed database never gets an instance, so nothing is called.
	New(Options{}).Reconcile(context.Background())
}

func TestAccessAndURLNeedADeclaredAndProvisionedDatabase(t *testing.T) {
	m := New(Options{DataDir: t.TempDir()})
	m.Reload([]model.Instance{databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true})}, nil)
	if _, err := m.URL(model.Of("shop", "other", "production")); !errors.Is(err, ErrUnknownDatabase) {
		t.Errorf("undeclared: %v", err)
	}
	if _, err := m.Access(shopDB); !errors.Is(err, ErrNotProvisioned) {
		t.Errorf("not provisioned: %v", err)
	}
	if err := writeSecret(m.roleFile("shop-db"), "p@ss/word"); err != nil {
		t.Fatal(err)
	}
	got, err := m.URL(shopDB)
	if err != nil || got != "postgresql://shop-db:p%40ss%2Fword@keelson-postgres:5432/shop-db" {
		t.Errorf("%q %v", got, err)
	}
	a, err := m.Access(shopDB)
	if err != nil || a.Host != Container || a.Port != ContainerPort || a.Network != Network || a.Database != "shop-db" || a.User != "shop-db" || a.Password.Reveal() != "p@ss/word" {
		t.Errorf("%+v %v", a, err)
	}
	if s := fmt.Sprintf("%v %+v %s", a, a, a.Password); strings.Contains(s, "p@ss") {
		t.Errorf("the password prints: %s", s)
	}
}

type fakeConn struct{ plain, secret map[string]string }

type fakeConns map[string]fakeConn

func (f fakeConns) Fields(name string) (map[string]string, map[string]string, bool) {
	c, ok := f[name]
	return c.plain, c.secret, ok
}

func TestRegistryAuthUsesTheServersRegistryConnectionForTheImagesHost(t *testing.T) {
	conns := fakeConns{"registry/hub": {plain: map[string]string{"host": "docker.io", "username": "me"}, secret: map[string]string{"password": "tok"}}}
	m := New(Options{Connections: conns})
	m.Reload(nil, &model.Server{Registries: []string{"registry/hub"}})
	got, err := m.registryAuth("postgres")
	if err != nil || got != docker.RegistryAuth("docker.io", "me", "tok") {
		t.Errorf("%q %v", got, err)
	}
	if got, err := m.registryAuth("ghcr.io/me/pg"); err != nil || got != "" {
		t.Errorf("another registry: %q %v", got, err)
	}
	if registryHost("localhost:5000/pg") != "localhost:5000" || registryHost("postgres") != "docker.io" {
		t.Error("registry host")
	}
}

// ---- Ensure, Drop and RotatePassword against a fake engine ----

// fakeEngine is a healthy instance that runs every psql command it is given and remembers it.
type fakeEngine struct {
	mu       sync.Mutex
	specs    []docker.ContainerSpec
	output   map[string][]string
	hostPort uint16
	// networks are those the instance is on, in the order it joined them.
	networks []string
}

func (f *fakeEngine) Create(_ context.Context, spec docker.ContainerSpec) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.specs = append(f.specs, spec)
	return spec.Name, nil
}

func (f *fakeEngine) Start(context.Context, string) error                { return nil }
func (f *fakeEngine) RemoveThrowaway(context.Context, string) error      { return nil }
func (f *fakeEngine) Wait(context.Context, string) (int, error)          { return 0, nil }
func (f *fakeEngine) Remove(context.Context, string) error               { return nil }
func (f *fakeEngine) Rename(context.Context, string, string) error       { return nil }
func (f *fakeEngine) ImageID(context.Context, string) (string, error)    { return "", nil }
func (f *fakeEngine) Stop(context.Context, string, int) error            { return nil }
func (f *fakeEngine) RemoveVolume(context.Context, string) (bool, error) { return true, nil }
func (f *fakeEngine) ListImages(context.Context, string) ([]docker.Image, error) {
	return []docker.Image{{RepoTags: []string{"postgres:16-alpine"}}}, nil
}
func (f *fakeEngine) Pull(context.Context, string, string, string, func(string)) error { return nil }
func (f *fakeEngine) EnsureNetwork(context.Context, string, map[string]string) (bool, error) {
	return false, nil
}
func (f *fakeEngine) ConnectNetwork(_ context.Context, network, _ string) error {
	f.networks = append(f.networks, network)
	return nil
}
func (f *fakeEngine) EnsureVolume(context.Context, string, map[string]string) (bool, error) {
	return false, nil
}
func (f *fakeEngine) VolumeExists(context.Context, string) (bool, error) { return true, nil }
func (f *fakeEngine) PutFile(context.Context, string, string, string, []byte, int, int, int64) error {
	return nil
}

func (f *fakeEngine) Inspect(context.Context, string) (*docker.Detail, error) {
	d := &docker.Detail{
		Image:  "postgres:16-alpine",
		Labels: map[string]string{PostgreSQL.label(): "true", PostgreSQL.specLabel(): PostgreSQL.specHash((*model.Server)(nil).PostgresSettings())},
		State:  docker.State{Status: "running", Running: true, Health: "healthy"},

		Networks: slices.Clone(f.networks),
	}
	if f.hostPort != 0 {
		d.ConfiguredPorts = []docker.Port{{PrivatePort: ContainerPort, PublicPort: f.hostPort}}
	}
	return d, nil
}

func (f *fakeEngine) Logs(_ context.Context, id string, _ docker.LogOptions, fn func(docker.LogLine) error) error {
	f.mu.Lock()
	var spec docker.ContainerSpec
	for _, s := range f.specs {
		if s.Name == id {
			spec = s
		}
	}
	f.mu.Unlock()
	for key, lines := range f.output {
		if strings.Contains(strings.Join(spec.Cmd, " "), key) {
			for _, l := range lines {
				if err := fn(docker.LogLine{Line: l}); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// commands are the SQL statements (the -c arguments) of every psql container run so far, in order.
func (f *fakeEngine) commands() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, s := range f.specs {
		for i, a := range s.Cmd {
			if a == "-c" && i+1 < len(s.Cmd) {
				out = append(out, s.Cmd[i+1])
			}
		}
	}
	return out
}

// leaks says whether secret is anywhere in what the containers were given.
func (f *fakeEngine) leaks(secret string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, s := range f.specs {
		if strings.Contains(strings.Join(s.Cmd, " "), secret) {
			return true
		}
		for _, e := range s.Env {
			if strings.Contains(e, secret) {
				return true
			}
		}
	}
	return false
}

func newReadyManager(t *testing.T, eng *fakeEngine, busy func(model.Ref) bool) *Manager {
	t.Helper()
	m := New(Options{Engine: eng, Busy: busy, DataDir: t.TempDir(), Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	m.Reload([]model.Instance{databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true})}, nil)
	if err := writeSecret(m.superFile(), "super-password"); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestEnsureCreatesTheRoleAndDatabaseOnceAndKeepsItsPassword(t *testing.T) {
	eng := &fakeEngine{}
	m := newReadyManager(t, eng, nil)
	a, err := m.Ensure(context.Background(), shopDB)
	if err != nil {
		t.Fatal(err)
	}
	if a.Database != "shop-db" || a.User != "shop-db" || a.Host != Container {
		t.Errorf("%+v", a)
	}
	pw := a.Password.Reveal()
	info, err := os.Stat(m.roleFile("shop-db"))
	if err != nil || info.Mode().Perm() != 0o600 || len(pw) < 40 {
		t.Fatalf("password file: %v %v, password %q", info, err, pw)
	}
	cmds := strings.Join(eng.commands(), "\n")
	for _, want := range []string{`CREATE ROLE "shop-db" LOGIN`, `CREATE DATABASE "shop-db" OWNER "shop-db"`, `REVOKE ALL ON DATABASE "shop-db" FROM PUBLIC`, "PASSWORD 'SCRAM-SHA-256$"} {
		if !strings.Contains(cmds, want) {
			t.Errorf("missing %s in:\n%s", want, cmds)
		}
	}
	if eng.leaks(pw) {
		t.Error("the role's password reached a container: only its verifier may")
	}
	again, err := m.Ensure(context.Background(), shopDB)
	if err != nil || again.Password.Reveal() != pw {
		t.Errorf("a second Ensure changed the password: %v", err)
	}
	if _, err := m.Ensure(context.Background(), model.Of("shop", "other", "production")); !errors.Is(err, ErrUnknownDatabase) {
		t.Errorf("undeclared: %v", err)
	}
}

// The first deployment of a database starts while the agent brings the instance up: it waits, where a request is refused.
func TestEnsureWaitsForTheOperationInProgress(t *testing.T) {
	m := newReadyManager(t, &fakeEngine{}, nil)
	end, err := m.begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := m.RotatePassword(context.Background(), shopDB); !errors.Is(err, ErrBusy) {
		t.Errorf("a request meanwhile: %v", err)
	}
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := m.Ensure(gone, shopDB); !errors.Is(err, context.Canceled) {
		t.Errorf("a cancelled deployment keeps waiting: %v", err)
	}
	done := make(chan error, 1)
	go func() { _, err := m.Ensure(context.Background(), shopDB); done <- err }()
	select {
	case err := <-done:
		t.Fatalf("Ensure did not wait: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	end()
	if err := <-done; err != nil {
		t.Errorf("once free: %v", err)
	}

	if end, err = m.begin(); err != nil {
		t.Fatal(err)
	}
	go func() { _, err := m.Ensure(context.Background(), shopDB); done <- err }()
	go m.Shutdown(time.Second)
	if err := <-done; !errors.Is(err, ErrShuttingDown) {
		t.Errorf("during the shutdown: %v", err)
	}
	end()
}

func TestHostURLUsesThePortTheInstanceIsPublishedOn(t *testing.T) {
	eng := &fakeEngine{hostPort: 5442}
	m := newReadyManager(t, eng, nil)
	if err := writeSecret(m.roleFile("shop-db"), "pw"); err != nil {
		t.Fatal(err)
	}
	got, err := m.HostURL(context.Background(), shopDB)
	if err != nil || got != "postgresql://shop-db:pw@127.0.0.1:5442/shop-db" {
		t.Errorf("%q %v", got, err)
	}
	eng.hostPort = 0
	var ie *InstanceError
	if _, err := m.HostURL(context.Background(), shopDB); !errors.As(err, &ie) {
		t.Errorf("an instance not published on loopback must be refused: %v", err)
	}
}

func TestDropRemovesEveryDatabaseOfTheRoleAndItsPasswordFile(t *testing.T) {
	hex := func(s string) string { return fmt.Sprintf("%x", s) }
	eng := &fakeEngine{output: map[string][]string{"pg_database": {hex("shop-db"), hex("shop-db_restore_20261101")}}}
	m := newReadyManager(t, eng, nil)
	if err := writeSecret(m.roleFile("shop-db"), "pw"); err != nil {
		t.Fatal(err)
	}
	// Drop works for a service that left the project files, too.
	m.Reload(nil, nil)
	if err := m.Drop(context.Background(), shopDB); err != nil {
		t.Fatal(err)
	}
	cmds := strings.Join(eng.commands(), "\n")
	for _, want := range []string{`DROP DATABASE IF EXISTS "shop-db" WITH (FORCE)`, `DROP DATABASE IF EXISTS "shop-db_restore_20261101" WITH (FORCE)`, `DROP ROLE IF EXISTS "shop-db"`} {
		if !strings.Contains(cmds, want) {
			t.Errorf("missing %s in:\n%s", want, cmds)
		}
	}
	if _, err := os.Stat(m.roleFile("shop-db")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("the password file stays: %v", err)
	}
}

func TestAPreviewHasADatabaseOfItsOwn(t *testing.T) {
	template := databaseInstance(model.Of("shop", "db", "previews"), &model.Database{Engine: "postgres", Managed: true})
	template.Env = &model.Env{Name: "previews", Generated: true}
	// This production service would be named like the database of preview 7.
	clash := model.Of("shop", "db-pr-7", "production")
	eng := &fakeEngine{output: map[string][]string{"pg_database": {fmt.Sprintf("%x", "shop-db-pr-5")}}}
	m := newReadyManager(t, eng, nil)
	m.Reload([]model.Instance{
		databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true}),
		databaseInstance(clash, &model.Database{Engine: "postgres", Managed: true}), template,
	}, nil)
	if got := m.current().managed; len(got) != 2 {
		t.Errorf("a template is no database: %v", got)
	}
	own := model.Of("shop", "db", "pr-5")
	a, err := m.Ensure(context.Background(), own)
	if err != nil || a.Database != "shop-db-pr-5" || a.User != "shop-db-pr-5" {
		t.Fatalf("%+v %v", a, err)
	}
	if u, err := m.URL(own); err != nil || !strings.HasSuffix(u, "/shop-db-pr-5") {
		t.Errorf("%q %v", u, err)
	}
	for _, ref := range []model.Ref{model.Of("shop", "db", "staging"), model.Of("shop", "db", "previews"), model.Of("shop", "other", "pr-5"), model.Of("blog", "db", "pr-5")} {
		if _, err := m.Ensure(context.Background(), ref); !errors.Is(err, ErrUnknownDatabase) {
			t.Errorf("%s: %v", ref, err)
		}
	}
	if err := m.Drop(context.Background(), own); err != nil {
		t.Fatal(err)
	}
	if cmds := strings.Join(eng.commands(), "\n"); !strings.Contains(cmds, `DROP DATABASE IF EXISTS "shop-db-pr-5" WITH (FORCE)`) || strings.Contains(cmds, `DROP DATABASE IF EXISTS "shop-db" `) {
		t.Errorf("%s", cmds)
	}

	// It never reaches the database of another service, nor drops it.
	if err := writeSecret(m.roleFile("shop-db-pr-7"), "pw"); err != nil {
		t.Fatal(err)
	}
	ran := len(eng.commands())
	var ce *ConflictError
	if _, err := m.Ensure(context.Background(), model.Of("shop", "db", "pr-7")); !errors.As(err, &ce) {
		t.Errorf("ensure: %v", err)
	}
	if _, err := m.URL(model.Of("shop", "db", "pr-7")); !errors.As(err, &ce) {
		t.Errorf("url: %v", err)
	}
	if err := m.Drop(context.Background(), model.Of("shop", "db", "pr-7")); !errors.As(err, &ce) {
		t.Errorf("drop: %v", err)
	}
	if got := eng.commands(); len(got) != ran {
		t.Errorf("nothing may run: %v", got[ran:])
	}
}

func TestDropAndRotateRefuseWhileABackupOrRestoreRuns(t *testing.T) {
	eng := &fakeEngine{}
	m := newReadyManager(t, eng, func(ref model.Ref) bool { return ref == shopDB })
	if err := writeSecret(m.roleFile("shop-db"), "pw"); err != nil {
		t.Fatal(err)
	}
	var ce *ConflictError
	if err := m.Drop(context.Background(), shopDB); !errors.As(err, &ce) {
		t.Errorf("drop: %v", err)
	}
	if err := m.RotatePassword(context.Background(), shopDB); !errors.As(err, &ce) {
		t.Errorf("rotate: %v", err)
	}
	if len(eng.commands()) != 0 {
		t.Errorf("nothing may run: %v", eng.commands())
	}
	if pw, _ := readSecret(m.roleFile("shop-db")); pw != "pw" {
		t.Error("the password changed")
	}
}

func TestRotatePasswordWritesTheFileFirstAndSendsOnlyAVerifier(t *testing.T) {
	eng := &fakeEngine{}
	m := newReadyManager(t, eng, nil)
	if err := writeSecret(m.roleFile("shop-db"), "old-password"); err != nil {
		t.Fatal(err)
	}
	if err := m.RotatePassword(context.Background(), shopDB); err != nil {
		t.Fatal(err)
	}
	pw, _ := readSecret(m.roleFile("shop-db"))
	if pw == "old-password" || len(pw) < 40 {
		t.Errorf("the password was not replaced: %q", pw)
	}
	if cmds := strings.Join(eng.commands(), "\n"); !strings.Contains(cmds, `ALTER ROLE "shop-db" WITH PASSWORD 'SCRAM-SHA-256$`) {
		t.Errorf("no verifier: %s", cmds)
	}
	if eng.leaks(pw) {
		t.Error("the new password reached a container")
	}
}

func TestStatusListsTheDeclaredDatabasesWithoutStartingAnything(t *testing.T) {
	eng := &fakeEngine{hostPort: 5442}
	m := newReadyManager(t, eng, nil)
	st, err := m.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !st.Exists || !st.Running || !st.SettingsCurrent || st.Major != 16 || st.Port != 5442 || len(st.Databases) != 1 || st.Databases[0].Name != "shop-db" || st.Databases[0].Ref != shopDB {
		t.Errorf("%+v", st)
	}
}

func TestTheInstanceIsPutBackOnTheNetworksOfPrivateProjects(t *testing.T) {
	eng := &fakeEngine{}
	m := newReadyManager(t, eng, nil)
	in := func(project, network string) model.Instance {
		i := databaseInstance(model.Of(project, "db", "production"), &model.Database{Engine: "postgres", Managed: true})
		i.Project = &model.Project{Name: project, Network: network}
		return i
	}
	m.Reload([]model.Instance{in("shop", model.NetworkPrivate), in("old", "")}, nil)
	for range 2 { // the second finds it there
		m.Reconcile(context.Background())
	}
	if !slices.Equal(eng.networks, []string{"keelson-net-shop"}) {
		t.Errorf("on %q", eng.networks)
	}
	eng.networks = nil // the container was removed by hand and made again
	m.Reconcile(context.Background())
	if !slices.Equal(eng.networks, []string{"keelson-net-shop"}) {
		t.Errorf("after a new container: %q", eng.networks)
	}
}
