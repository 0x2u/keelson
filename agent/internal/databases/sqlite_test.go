package databases

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// plainSQLite is what the fake sqlite-snapshot writes: the copy of the database, in the clear.
const plainSQLite = "SQLite format 3\x00 the pages of the database"

// testAgentBinary is the agent executable the harness's service mounts.
const testAgentBinary = "/usr/local/bin/keelson-agent"

const b42File = "/var/lib/docker/volumes/b42-api-data/_data/b42.sqlite"

// newSQLiteHarness is the harness for shop/db as a sqlite database: where says where its file is (path, or volume and
// path), resources declares the project's volumes.
func newSQLiteHarness(t *testing.T, resources, where string) *harness {
	t.Helper()
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	return harnessOf(t, id, t.TempDir(), fmt.Sprintf(`schema: 2
project: shop
%s
services:
  db:
    kind: database
    engine: sqlite
    %s
    backups:
      schedule: "0 3 * * *"
      recipients: ["%s"]
      keep: 3
      destinations: [{local: /var/backups/keelson}]
`, resources, where, id.Recipient()))
}

// seedSQLite stores an encrypted sqlite backup of the given kind taken at "at" in the destination.
func (h *harness) seedSQLite(kind string, at time.Time) string {
	h.t.Helper()
	dir := h.t.TempDir()
	os.WriteFile(filepath.Join(dir, "dump"), []byte(plainSQLite), 0o600)
	if _, err := encryptFile(filepath.Join(dir, "dump"), filepath.Join(dir, "dump.age"), []string{h.id.Recipient().String()}); err != nil {
		h.t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "dump.age"))
	key := backupKey(shopName, kind, sqliteKeySuffix, at)
	h.dest.objects[key] = b
	return key
}

func TestASqliteBackupCopiesTheFileInAThrowawayContainerAndStoresItEncrypted(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	out, err := h.backup()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}

	snaps := h.eng.specsOf("sqlite-snapshot")
	if len(snaps) != 1 || len(h.eng.specs) != 1 {
		t.Fatalf("one container, the snapshot: %v", h.rec.list())
	}
	spec := snaps[0]
	staging := bindOf(spec, outMount)
	if filepath.Dir(staging) != filepath.Join(h.dataDir, stagingDir) {
		t.Errorf("the copy goes to the run's staging directory: %q", staging)
	}
	wantBinds := []string{testAgentBinary + ":/keelson-agent:ro", "/var/lib/docker/volumes/b42-api-data/_data:/src", staging + ":/out"}
	wantCmd := []string{"sqlite-snapshot", "--owner", h.svc.user, "/src/b42.sqlite", "/out/dump"}
	if spec.Image != agentImage || !slices.Equal(spec.Entrypoint, []string{"/keelson-agent"}) || spec.User != "0:0" || spec.NetworkMode != "none" ||
		!slices.Equal(spec.Binds, wantBinds) || !slices.Equal(spec.Cmd, wantCmd) || len(spec.Env) != 0 {
		t.Errorf("snapshot container:\n got  %s %v %s %s %v %v %v\n want %s binds %v cmd %v", spec.Image, spec.Entrypoint, spec.User, spec.NetworkMode, spec.Binds, spec.Cmd, spec.Env, agentImage, wantBinds, wantCmd)
	}
	if spec.Labels[jobLabel] != "true" || spec.Labels[model.LabelRole] != model.RoleStep || spec.Labels[model.LabelProject] != "shop" || spec.RestartPolicy != "no" || !strings.HasPrefix(spec.Name, "keelson-db-shop-db-") {
		t.Errorf("a throwaway container like the others: %s %v %s", spec.Name, spec.Labels, spec.RestartPolicy)
	}
	if !slices.Equal(h.eng.pulled, []string{agentImage}) {
		t.Errorf("only the image of the snapshot is pulled: %v", h.eng.pulled)
	}

	key := "shop-db/shop-db-20261021T030000Z.sqlite.age"
	if keys := h.dest.keys(); !slices.Equal(keys, []string{key}) {
		t.Fatalf("stored: %v", keys)
	}
	r, err := age.Decrypt(bytes.NewReader(h.dest.objects[key]), h.id)
	if err != nil {
		t.Fatal(err)
	}
	if plain, _ := io.ReadAll(r); string(plain) != plainSQLite {
		t.Errorf("the stored backup decrypts to the copy: %q", plain)
	}
	if bytes.Contains(h.dest.objects[key], []byte("SQLite format 3")) {
		t.Error("the copy is stored encrypted")
	}
	last := out[strings.LastIndex(out, "\n")+1:]
	if !strings.HasPrefix(last, "backup "+key+": 2 tables in the snapshot (SQLite 3.46.0, 3 pages), integrity ok") || !strings.Contains(out, "copying "+b42File) {
		t.Errorf("output:\n%s", out)
	}
	if left := h.stagingLeft(); len(left) != 0 {
		t.Errorf("staging left: %v", left)
	}
	if len(h.eng.removed) != 1 {
		t.Errorf("the container is removed: %v", h.eng.removed)
	}
	if list, err := h.svc.Backups(t.Context(), shopRef); err != nil || len(list) != 1 || list[0].Key != key {
		t.Errorf("the backup is listed: %+v %v", list, err)
	}
}

func TestASqliteFileInAVolumeMountsTheProjectsVolume(t *testing.T) {
	h := newSQLiteHarness(t, "resources: {volumes: {data: {}}}", "volume: data\n    path: db/app.sqlite")
	if out, err := h.backup(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	spec := h.eng.specsOf("sqlite-snapshot")[0]
	if spec.Binds[1] != "keelson-shop-production-data:/src" || spec.Cmd[3] != "/src/db/app.sqlite" {
		t.Errorf("the volume is mounted whole, the file is under it: %v %v", spec.Binds, spec.Cmd)
	}
}

func TestSqliteBackupsFollowTheRetentionRules(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	var old []string
	for d := 1; d <= 4; d++ {
		old = append(old, h.seedSQLite(KindScheduled, testNow.AddDate(0, 0, -d)))
	}
	preDeploy := h.seedSQLite(KindPreDeploy, testNow.AddDate(0, 0, -10))
	if out, err := h.backup(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	want := []string{"shop-db/shop-db-20261021T030000Z.sqlite.age", old[0], old[1], preDeploy}
	got := h.dest.keys()
	slices.Sort(got)
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Errorf("keep: 3 keeps the newest three scheduled ones and the pre-deploy one apart:\n got  %v\n want %v", got, want)
	}
}

func TestAFailedSqliteSnapshotStoresNothing(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	h.eng.snapCode = 1
	_, err := h.backup()
	if err == nil || !strings.Contains(err.Error(), "malformed") {
		t.Fatalf("the reason of the failure is the error: %v", err)
	}
	if len(h.dest.keys()) != 0 || h.rec.has("put") {
		t.Errorf("nothing is stored: %v", h.rec.list())
	}
	if left := h.stagingLeft(); len(left) != 0 {
		t.Errorf("staging left: %v", left)
	}
}

func TestTheLiveProbeOfASqliteFileSkipsTheIntegrityCheckAndIsRemembered(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	for range 2 {
		live, err := h.svc.Live(t.Context(), shopRef)
		if err != nil || live.ServerVersion != "3.46.0" || live.SizeBytes != 2<<20 || live.ClientImage != agentImage {
			t.Fatalf("%+v %v", live, err)
		}
	}
	checks := h.eng.specsOf("sqlite-check live")
	if len(checks) != 1 || len(h.eng.specs) != 1 {
		t.Fatalf("one probe for both calls: %v", h.rec.list())
	}
	want := []string{"sqlite-check", "--no-integrity", "/src/b42.sqlite"}
	if !slices.Equal(checks[0].Cmd, want) || !slices.Equal(checks[0].Binds, []string{testAgentBinary + ":/keelson-agent:ro", "/var/lib/docker/volumes/b42-api-data/_data:/src"}) {
		t.Errorf("probe: %v %v", checks[0].Cmd, checks[0].Binds)
	}
}

func TestARestoreOverASqliteFileSavesItStopsWhatMountsItAndReplacesIt(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	services := h.withApp("/var/lib/docker/volumes/b42-api-data/_data:/data")
	h.eng.services = []serviceContainer{appContainer("production", docker.Mount{Type: "bind", Source: "/var/lib/docker/volumes/b42-api-data/_data"})}
	key := h.seedSQLite(KindScheduled, testNow.AddDate(0, 0, -1))

	if _, err := h.svc.Restore(t.Context(), RestoreRequest{Database: shopRef, Backup: key, Identity: h.id.String()}); err == nil || !strings.Contains(err.Error(), `confirm: "shop/db@production"`) {
		t.Fatalf("without confirmation: %v", err)
	}
	_, run, err := h.restore(RestoreRequest{Backup: key, Identity: h.id.String(), Overwrite: true, Confirm: shopRef.String()})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != store.JobSucceeded {
		t.Fatalf("%s\n%s", run.Detail, run.Output)
	}
	want := []string{"get " + key, "run sqlite-check backup", "list", "run sqlite-snapshot", "put shop-db/shop-db-20261021T030000Z-pre-restore.sqlite.age", "list",
		"stop keelson-shop-app-production 10", "run sqlite-restore", "start keelson-shop-app-production"}
	if got := h.rec.list(); !slices.Equal(got, want) {
		t.Errorf("steps:\n got  %v\n want %v", got, want)
	}
	if swap := h.eng.specsOf("sqlite-restore")[0]; !slices.Equal(swap.Cmd, []string{"sqlite-restore", "/out/dump", "/src/b42.sqlite"}) ||
		swap.Binds[1] != "/var/lib/docker/volumes/b42-api-data/_data:/src" {
		t.Errorf("swap: %v %v", swap.Cmd, swap.Binds)
	}
	if string(h.eng.restored) != plainSQLite {
		t.Errorf("restored %q", h.eng.restored)
	}
	if services.heldRefs() != "shop/app@production" || services.releases != 1 {
		t.Errorf("the service is held for the swap and given back: %q %d", services.heldRefs(), services.releases)
	}
}

func TestASqliteRestoreTestChecksTheDecryptedCopyAndCountsTheLiveFile(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	key := h.seedSQLite(KindScheduled, testNow.AddDate(0, 0, -1))
	h.seedSQLite(KindPreDeploy, testNow) // newer, but not what the schedule made
	secret := h.id.String()

	got, err := h.startTest(RestoreTestRequest{Identity: secret})
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != store.TestPassed || got.Backup != key || got.Scratch != "" {
		t.Fatalf("%+v", got)
	}
	want := []string{"items:40/42", "users:7/7"}
	if !slices.Equal(tablesString(got.Tables), want) {
		t.Errorf("tables: %v, want %v", tablesString(got.Tables), want)
	}
	steps := []string{"list", "get " + key, "run sqlite-check backup", "run sqlite-check live"}
	if !slices.Equal(h.rec.list(), steps) {
		t.Errorf("steps:\n got  %v\n want %v", h.rec.list(), steps)
	}
	if string(h.eng.restored) != plainSQLite {
		t.Errorf("the decrypted copy is what is checked: %q", h.eng.restored)
	}
	backup := h.eng.specsOf("sqlite-check backup")[0]
	if !slices.Equal(backup.Cmd, []string{"sqlite-check", "--rows", "/out/dump"}) || len(backup.Binds) != 2 || slices.ContainsFunc(backup.Binds, func(b string) bool { return strings.Contains(b, "b42-api-data") }) {
		t.Errorf("the copy is checked with its integrity, without the live file mounted: %v %v", backup.Cmd, backup.Binds)
	}
	live := h.eng.specsOf("sqlite-check live")[0]
	if !slices.Equal(live.Cmd, []string{"sqlite-check", "--rows", "--no-integrity", "/src/b42.sqlite"}) {
		t.Errorf("the live file is only counted: %v", live.Cmd)
	}
	if proofs := h.proofs(); !proofs["restore/"+shopRef.String()].Equal(testNow) {
		t.Errorf("a passed test is a proof: %v", proofs)
	}
	if left, _ := h.st.Scratches(t.Context()); len(left) != 0 {
		t.Errorf("no scratch database to sweep: %+v", left)
	}
	if left := h.stagingLeft(); len(left) != 0 {
		t.Errorf("staging left: %v", left)
	}
	if strings.Contains(fmt.Sprintf("%+v", h.eng.specs)+h.logs.String(), secret) {
		t.Error("the secret key reached a container or a log")
	}
}

func TestASqliteRestoreTestFailsOnACopyThatIsNotSound(t *testing.T) {
	h := newSQLiteHarness(t, "", "path: "+b42File)
	h.seedSQLite(KindScheduled, testNow.AddDate(0, 0, -1))
	h.eng.checkCode = 1
	got, err := h.startTest(RestoreTestRequest{Identity: h.id.String()})
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != store.TestFailed || !strings.Contains(got.Error, "integrity check failed") {
		t.Fatalf("%+v", got)
	}
	if len(h.proofs()) != 0 {
		t.Error("a failed test proves nothing")
	}
	if h.rec.has("run sqlite-check live") {
		t.Error("the live file is not read for a copy that failed")
	}

	// A wrong key fails the test before any container runs.
	other, _ := age.GenerateX25519Identity()
	h.eng.checkCode = 0
	got, err = h.startTest(RestoreTestRequest{Identity: other.String()})
	if err != nil || got.Status != store.TestFailed || !strings.Contains(got.Error, ErrWrongKey.Error()) {
		t.Errorf("%+v %v", got, err)
	}
}
