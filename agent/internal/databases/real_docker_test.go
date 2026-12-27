package databases

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/sqlitesnap"
	"github.com/0x2u/keelson/agent/internal/store"
)

// countingEngine counts the containers the service creates.
type countingEngine struct {
	*docker.Admin
	creates atomic.Int32
}

func (c *countingEngine) Create(ctx context.Context, s docker.ContainerSpec) (string, error) {
	c.creates.Add(1)
	return c.Admin.Create(ctx, s)
}

func dockerOut(t *testing.T, args ...string) string {
	t.Helper()
	out, err := exec.Command("docker", args...).CombinedOutput()
	if err != nil {
		t.Fatalf("docker %s: %v: %s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

// danglingVolumes lists the volumes no container uses.
func danglingVolumes(t *testing.T) []string {
	t.Helper()
	out := dockerOut(t, "volume", "ls", "-q", "-f", "dangling=true")
	if out == "" {
		return nil
	}
	f := strings.Fields(out)
	slices.Sort(f)
	return f
}

// newVolumes returns the volumes in now that are not in before.
func newVolumes(before, now []string) []string {
	var out []string
	for _, v := range now {
		if !slices.Contains(before, v) {
			out = append(out, v)
		}
	}
	return out
}

// TestRealDockerThrowawayContainersLeaveNoVolumeBehind runs the database service against a real PostgreSQL and a
// real engine, and counts the dangling volumes after many probes of the live server, a backup and a restore. The
// postgres image declares a VOLUME: without the removal of anonymous volumes each of those runs leaks one. It needs
// Docker with postgres:16-alpine and only runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerThrowawayContainersLeaveNoVolumeBehind(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	const image = "postgres:16-alpine"
	suffix := fmt.Sprintf("%d", os.Getpid())
	network, server := "kv-dbvol-net-"+suffix, "kv-dbvol-pg-"+suffix

	dockerOut(t, "network", "create", network)
	t.Cleanup(func() { exec.Command("docker", "network", "rm", network).Run() })
	dockerOut(t, "run", "-d", "--name", server, "--network", network,
		"-e", "POSTGRES_PASSWORD=kv-secret", "-e", "POSTGRES_USER=shop", "-e", "POSTGRES_DB=shop", image)
	// -v: the server's own anonymous volume goes with it.
	t.Cleanup(func() { exec.Command("docker", "rm", "-f", "-v", server).Run() })
	ready := false
	for i := 0; i < 60 && !ready; i++ {
		// The entrypoint starts a temporary server first: ask twice, a second apart.
		if exec.Command("docker", "exec", server, "pg_isready", "-U", "shop", "-d", "shop").Run() == nil {
			time.Sleep(2 * time.Second)
			ready = exec.Command("docker", "exec", server, "pg_isready", "-U", "shop", "-d", "shop").Run() == nil
		}
		if !ready {
			time.Sleep(time.Second)
		}
	}
	if !ready {
		t.Fatal("the PostgreSQL server did not come up")
	}
	dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop", "-c", "create table users (id int); insert into users select generate_series(1, 42)")

	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	conns := &fakeConns{conns: map[string]fakeConn{"postgres/main": {secret: map[string]string{"password": "kv-secret"}}}}
	backups := filepath.Join(dir, "backups")
	if err := os.MkdirAll(backups, 0o755); err != nil {
		t.Fatal(err)
	}
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	instancesOf := func(user string) []model.Instance {
		projects, issues := model.ParseProjects([]byte(fmt.Sprintf(`schema: 2
project: shop
services:
  db:
    kind: database
    engine: postgres
    host: %s
    database: shop
    user: %s
    network: %s
    version: 16
    uses: [{connection: postgres/main}]
    backups:
      schedule: "0 3 * * *"
      recipients: ["%s"]
      destinations: [{local: %s}]
`, server, user, network, id.Recipient(), backups)), "shop.yaml")
		if projects == nil {
			t.Fatalf("project: %+v", issues)
		}
		return (&model.Config{Projects: projects}).Instances()
	}
	st, err := store.Open(filepath.Join(dir, "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	eng := &countingEngine{Admin: docker.NewAdmin("/var/run/docker.sock")}
	svc := New(Options{Store: st, Engine: eng, Connections: conns, DataDir: filepath.Join(dir, "data"), Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	svc.Reload(instancesOf("shop"), nil)
	defer svc.Shutdown(time.Minute)
	ctx := context.Background()
	if err := svc.ensureImage(ctx, image, nil); err != nil {
		t.Fatal(err)
	}

	// The control: a throwaway container removed the old way leaks its anonymous volume. If it did not, this test
	// would prove nothing.
	before := danglingVolumes(t)
	if _, err := eng.Create(ctx, docker.ContainerSpec{Name: "kv-dbvol-control-" + suffix, Image: image, RestartPolicy: "no", StopTimeout: 1}); err != nil {
		t.Fatal(err)
	}
	if err := eng.Remove(ctx, "kv-dbvol-control-"+suffix); err != nil {
		t.Fatal(err)
	}
	leaked := newVolumes(before, danglingVolumes(t))
	if len(leaked) != 1 {
		t.Fatalf("the control must leak exactly one anonymous volume, got %v", leaked)
	}
	dockerOut(t, "volume", "rm", leaked[0]) // the test's own mess
	before = danglingVolumes(t)
	eng.creates.Store(0)

	// Opening the page many times, at once and one after the other: one container for the minute the answer is kept.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if live, err := svc.Live(ctx, shopRef); err != nil || live.ServerVersion == "" || live.SizeBytes == 0 {
				t.Errorf("live: %+v %v", live, err)
			}
		}()
	}
	wg.Wait()
	for i := 0; i < 20; i++ {
		if _, err := svc.Live(ctx, shopRef); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("28 calls to Live started %d container(s)", eng.creates.Load())
	if n := eng.creates.Load(); n != 1 {
		t.Errorf("28 calls to Live started %d containers, want 1", n)
	}
	// And the probe itself, forced to run again and again (the cache expired).
	for i := 0; i < 6; i++ {
		svc.mu.Lock()
		clear(svc.lives)
		svc.mu.Unlock()
		if _, err := svc.Live(ctx, shopRef); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("dangling volumes: %d at the start, %d after 7 real probes", len(before), len(danglingVolumes(t)))
	if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
		t.Errorf("%d probes leaked volumes: %v", 7, got)
	}

	// A backup: dump, verify, encrypt.
	if err := svc.Backup(ctx, shopRef, func(string) {}); err != nil {
		t.Fatal(err)
	}
	t.Logf("dangling volumes after a backup: %d", len(danglingVolumes(t)))
	if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
		t.Errorf("a backup leaked volumes: %v", got)
	}

	// A restore into a new database: verify, create, restore, count the rows.
	list, err := svc.Backups(ctx, shopRef)
	if err != nil || len(list) != 1 {
		t.Fatalf("backups: %+v %v", list, err)
	}
	started, err := svc.Restore(ctx, RestoreRequest{Database: shopRef, Backup: list[0].Key, Identity: id.String(), Target: "shop_copy"})
	if err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Minute)
	for {
		runs, err := svc.Restores(ctx, shopRef, 1)
		if err != nil {
			t.Fatal(err)
		}
		if len(runs) == 1 && runs[0].Status != store.JobRunning {
			if runs[0].Status != store.JobSucceeded {
				t.Fatalf("the restore %s ended %s: %s", started.RunID, runs[0].Status, runs[0].Output)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the restore did not end")
		}
		time.Sleep(200 * time.Millisecond)
	}
	if got := dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop_copy", "-At", "-c", "select count(*) from users"); got != "42" {
		t.Errorf("the restored database has %q rows, want 42", got)
	}
	t.Logf("dangling volumes after a restore: %d", len(danglingVolumes(t)))
	if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
		t.Errorf("a restore leaked volumes: %v", got)
	}

	// A restore test, first beside the live database, then in a PostgreSQL of its own, for a role that may only read.
	dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop", "-c", "create role reader login password 'kv-secret'; grant select on users to reader")
	for _, user := range []string{"shop", "reader"} {
		svc.Reload(instancesOf(user), nil)
		eng.creates.Store(0)
		started, err := svc.StartRestoreTest(ctx, RestoreTestRequest{Database: shopRef, Identity: id.String()})
		if err != nil {
			t.Fatal(err)
		}
		svc.wg.Wait()
		tests, err := svc.RestoreTests(ctx, shopRef, 1)
		if err != nil || len(tests) != 1 || tests[0].ID != started.ID {
			t.Fatalf("%+v %v", tests, err)
		}
		if got := tests[0]; got.Status != store.TestPassed || fmt.Sprint(tablesString(got.Tables)) != "[public.users:42/42]" {
			t.Errorf("as %s: %s %s %v", user, got.Status, got.Error, tablesString(got.Tables))
		}
		t.Logf("a restore test as %s: %d containers", user, eng.creates.Load())
		if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
			t.Errorf("a restore test as %s leaked volumes: %v", user, got)
		}
	}
	if got := dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop", "-Atc", "select count(*) from pg_database where datname like 'shop_rt_%'"); got != "0" {
		t.Errorf("%s scratch databases left", got)
	}
	// No throwaway container is left either.
	if left := dockerOut(t, "ps", "-a", "-q", "--filter", "label=keelson.job=true"); left != "" {
		t.Errorf("throwaway containers left: %s", left)
	}
}

// TestRealDockerSqliteBackupLiveAndRestoreTest backs up a WAL-mode SQLite file that a writer holds open, through a real
// engine and the real agent binary (built here, static), then probes it and runs a restore test. The copy must hold the
// rows still in the write-ahead log, nothing in the database's directory may be left owned by root, and no container or
// volume may be left. It needs Docker and only runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerSqliteBackupLiveAndRestoreTest(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "keelson-agent")
	build := exec.Command("go", "build", "-o", bin, "../../cmd/keelson-agent")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the agent: %v\n%s", err, out)
	}

	appDir := filepath.Join(dir, "app")
	os.MkdirAll(appDir, 0o755)
	file := filepath.Join(appDir, "app.sqlite")
	w, err := sql.Open("sqlite", "file:"+file+"?_pragma=journal_mode(WAL)&_pragma=wal_autocheckpoint(0)")
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetMaxOpenConns(1)
	if _, err := w.Exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)"); err != nil {
		t.Fatal(err)
	}
	for i := range 42 {
		if _, err := w.Exec("INSERT INTO users (name) VALUES (?)", fmt.Sprint("user ", i)); err != nil {
			t.Fatal(err)
		}
	}
	if info, err := os.Stat(file + "-wal"); err != nil || info.Size() == 0 {
		t.Fatalf("the rows must be in the write-ahead log: %v", err)
	}

	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	backups := filepath.Join(dir, "backups")
	projects, issues := model.ParseProjects([]byte(fmt.Sprintf(`schema: 2
project: shop
services:
  db:
    kind: database
    engine: sqlite
    path: %s
    backups:
      schedule: "0 3 * * *"
      recipients: ["%s"]
      destinations: [{local: %s}]
`, file, id.Recipient(), backups)), "shop.yaml")
	if projects == nil {
		t.Fatalf("project: %+v", issues)
	}
	st, err := store.Open(filepath.Join(dir, "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	eng := &countingEngine{Admin: docker.NewAdmin("/var/run/docker.sock")}
	svc := New(Options{Store: st, Engine: eng, DataDir: filepath.Join(dir, "data"), Log: slog.New(slog.NewTextHandler(io.Discard, nil)), AgentBinary: bin})
	svc.Reload((&model.Config{Projects: projects}).Instances(), nil)
	defer svc.Shutdown(time.Minute)
	ctx := context.Background()
	if err := svc.ensureImage(ctx, agentImage, nil); err != nil {
		t.Fatal(err)
	}
	before := danglingVolumes(t)

	var out []string
	if err := svc.Backup(ctx, shopRef, func(l string) { out = append(out, l) }); err != nil {
		t.Fatalf("%v\n%s", err, strings.Join(out, "\n"))
	}
	t.Log(out[len(out)-1])
	list, err := svc.Backups(ctx, shopRef)
	if err != nil || len(list) != 1 || !strings.HasSuffix(list[0].Key, ".sqlite.age") {
		t.Fatalf("backups: %+v %v", list, err)
	}
	plain := filepath.Join(dir, "restored.sqlite")
	if err := decryptFile(filepath.Join(backups, list[0].Key), plain, id); err != nil {
		t.Fatal(err)
	}
	sum, err := sqlitesnap.Check(ctx, plain, sqlitesnap.Options{Integrity: true, Rows: true})
	if err != nil || len(sum.Rows) != 1 || sum.Rows[0].Rows != 42 {
		t.Fatalf("the backup holds the 42 rows of the log: %+v %v", sum, err)
	}

	live, err := svc.Live(ctx, shopRef)
	if err != nil || live.ServerVersion == "" || live.SizeBytes == 0 {
		t.Fatalf("live: %+v %v", live, err)
	}
	test, err := svc.StartRestoreTest(ctx, RestoreTestRequest{Database: shopRef, Identity: id.String()})
	if err != nil {
		t.Fatal(err)
	}
	svc.wg.Wait()
	tests, err := svc.RestoreTests(ctx, shopRef, 1)
	if err != nil || len(tests) != 1 || tests[0].ID != test.ID || tests[0].Status != store.TestPassed {
		t.Fatalf("restore test: %+v %v", tests, err)
	}

	// The application keeps writing, and nothing beside its file belongs to root.
	if _, err := w.Exec("INSERT INTO users (name) VALUES ('after')"); err != nil {
		t.Errorf("the application writes after the backup: %v", err)
	}
	// Once the application closed the file (its log and index are gone), a backup creates the index as root: SQLite hands
	// it to the owner of the file.
	w.Close()
	if _, err := os.Stat(file + "-shm"); !os.IsNotExist(err) {
		t.Fatalf("the last writer removes the index when it closes: %v", err)
	}
	svc.now = func() time.Time { return time.Now().Add(time.Hour) }
	if err := svc.Backup(ctx, shopRef, func(string) {}); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(appDir)
	t.Logf("in the database's directory after a backup of the closed file: %d entries", len(entries))
	for _, e := range entries {
		info, _ := e.Info()
		if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) != os.Getuid() {
			t.Errorf("%s belongs to uid %d", e.Name(), st.Uid)
		}
	}
	if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
		t.Errorf("volumes leaked: %v", got)
	}
	if left := dockerOut(t, "ps", "-a", "-q", "--filter", "label=keelson.job=true"); left != "" {
		t.Errorf("throwaway containers left: %s", left)
	}
}

// TestRealDockerVolumeBackupAndRestore writes files of several owners and kinds in a volume that a running service mounts,
// backs them up through a real engine and the real agent binary, changes them, restores, and compares what the volume holds.
// The service must have been stopped for the swap and be running again. It needs Docker with postgres:17-alpine and only
// runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerVolumeBackupAndRestore(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "keelson-agent")
	build := exec.Command("go", "build", "-o", bin, "../../cmd/keelson-agent")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the agent: %v\n%s", err, out)
	}

	project := fmt.Sprintf("kvvol%d", os.Getpid())
	ref, app := model.Of(project, "db", "production"), model.Of(project, "app", "production")
	volume, container := ref.Volume("data"), "kv-vol-app-"+project
	in := func(script string) string {
		return dockerOut(t, "run", "--rm", "--network", "none", "-v", volume+":/d", "-w", "/d", agentImage, "sh", "-euc", script)
	}
	dockerOut(t, "volume", "create", volume)
	t.Cleanup(func() { exec.Command("docker", "volume", "rm", "-f", volume).Run() })
	in(`mkdir -p uploads/2025 empty; echo first > notes.txt; head -c 100000 /dev/urandom > uploads/2025/photo
		ln notes.txt notes.link; ln -s uploads/2025/photo latest; chown -R 1234:2345 uploads; chmod 2750 uploads; chmod 600 notes.txt; chown 999:999 .`)
	args := []string{"run", "-d", "--name", container, "-v", volume + ":/data"}
	for k, v := range app.Labels("app") {
		args = append(args, "--label", k+"="+v)
	}
	dockerOut(t, append(args, agentImage, "sleep", "600")...)
	t.Cleanup(func() { exec.Command("docker", "rm", "-f", "-v", container).Run() })
	listing := func() string {
		return in(`stat -c '%a %u:%g' .; find . -mindepth 1 -exec stat -c '%n %F %a %u:%g %Y' {} + | sort; find . -type f -exec sha256sum {} + | sort -k2; readlink latest; stat -c %h notes.txt`)
	}
	saved := listing()

	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	projects, issues := model.ParseProjects([]byte(fmt.Sprintf(`schema: 2
project: %s
resources: {volumes: {data: {}}}
services:
  db:
    kind: database
    engine: volume
    volume: data
    backups:
      schedule: "0 3 * * *"
      recipients: ["%s"]
      destinations: [{local: %s}]
  app:
    kind: container
    image: postgres:17-alpine
    run: {volumes: ["data:/data"], stop_timeout: 1s}
`, project, id.Recipient(), filepath.Join(dir, "backups"))), "project.yaml")
	if projects == nil {
		t.Fatalf("project: %+v", issues)
	}
	st, err := store.Open(filepath.Join(dir, "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	svc := New(Options{Store: st, Engine: docker.NewAdmin("/var/run/docker.sock"), DataDir: filepath.Join(dir, "data"), Log: slog.New(slog.NewTextHandler(io.Discard, nil)), AgentBinary: bin})
	svc.Reload((&model.Config{Projects: projects}).Instances(), nil)
	services := &fakeServices{}
	svc.SetServices(services)
	defer svc.Shutdown(time.Minute)
	ctx := context.Background()

	var out []string
	if err := svc.Backup(ctx, ref, func(l string) { out = append(out, l) }); err != nil {
		t.Fatalf("%v\n%s", err, strings.Join(out, "\n"))
	}
	list, err := svc.Backups(ctx, ref)
	if err != nil || len(list) != 1 || !strings.HasSuffix(list[0].Key, ".tar.gz.age") {
		t.Fatalf("backups: %+v %v", list, err)
	}
	in(`echo second > notes.txt; rm -rf uploads latest; echo later > new.txt; chown 1:1 .`)

	svc.now = func() time.Time { return time.Now().Add(time.Hour) }
	before := danglingVolumes(t)
	started, err := svc.Restore(ctx, RestoreRequest{Database: ref, Backup: list[0].Key, Identity: id.String(), Overwrite: true, Confirm: ref.String()})
	if err != nil {
		t.Fatal(err)
	}
	svc.wg.Wait()
	run, err := st.GetJobRun(ctx, started.RunID)
	if err != nil || run.Status != store.JobSucceeded {
		t.Fatalf("%v %s\n%s", err, run.Detail, run.Output)
	}
	t.Log(run.Output)
	if got := listing(); got != saved {
		t.Errorf("restored:\n%s\nwant:\n%s", got, saved)
	}
	if running := dockerOut(t, "inspect", "-f", "{{.State.Running}}", container); running != "true" || !strings.Contains(run.Output, "stopping "+container) {
		t.Errorf("the service is stopped for the swap and started again: running=%s\n%s", running, run.Output)
	}
	if services.releases != 1 {
		t.Errorf("released %d", services.releases)
	}
	if got := newVolumes(before, danglingVolumes(t)); len(got) != 0 {
		t.Errorf("volumes leaked: %v", got)
	}
}
