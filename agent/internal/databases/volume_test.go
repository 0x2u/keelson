package databases

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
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
	"github.com/0x2u/keelson/agent/internal/volumesnap"
)

const shopVolume = "keelson-shop-production-data"

var appRef = model.Of("shop", "app", "production")

// fakeServices plays the deploy engine: busy refuses to hold anything.
type fakeServices struct {
	busy     error
	held     [][]model.Ref
	releases int
}

func (f *fakeServices) HoldServices(refs []model.Ref) (func(), error) {
	if f.busy != nil {
		return nil, f.busy
	}
	f.held = append(f.held, refs)
	return func() { f.releases++ }, nil
}

func (f *fakeServices) heldRefs() string {
	var out []string
	for _, refs := range f.held {
		for _, r := range refs {
			out = append(out, r.String())
		}
	}
	return strings.Join(out, " ")
}

// withApp adds the container service shop/app, which mounts volume, and gives the service something to hold it with.
func (h *harness) withApp(volume string) *fakeServices {
	h.instances = append(h.instances, model.Instance{Ref: appRef, Service: &model.Service{Name: "app", Kind: "container",
		Spec: &model.Container{Run: &model.Run{Volumes: []string{volume}}}}})
	h.svc = h.newService()
	services := &fakeServices{}
	h.svc.SetServices(services)
	return services
}

// appContainer is the running container of shop/app in env.
func appContainer(env string, mounts ...docker.Mount) serviceContainer {
	ref := model.Of("shop", "app", env)
	name := "keelson-shop-app-" + env
	return serviceContainer{Container: docker.Container{ID: name, Name: name, Labels: ref.Labels("app")}, mounts: mounts}
}

func volumeMount(name string) docker.Mount {
	return docker.Mount{Type: "volume", Name: name, Source: "/var/lib/docker/volumes/" + name + "/_data", Destination: "/data"}
}

// newVolumeHarness is the harness for shop/db as the volume "data", which shop/app mounts and whose container runs.
func newVolumeHarness(t *testing.T) (*harness, *fakeServices, string) {
	t.Helper()
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	h := harnessOf(t, id, t.TempDir(), fmt.Sprintf(`schema: 2
project: shop
resources: {volumes: {data: {}}}
services:
  db:
    kind: database
    engine: volume
    volume: data
    backups:
      schedule: "0 3 * * *"
      recipients: ["%s"]
      keep: 3
      destinations: [{local: /var/backups/keelson}]
`, id.Recipient()))
	services := h.withApp("data:/data")
	dir := t.TempDir()
	h.eng.volumes[shopVolume] = dir
	h.eng.services = []serviceContainer{appContainer("production", volumeMount(shopVolume))}
	writeFiles(t, dir, map[string]string{"notes.txt": "first", "uploads/a.bin": "aaaa"})
	return h, services, dir
}

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		path := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// filesIn lists the files under dir as "name=content".
func filesIn(t *testing.T, dir string) string {
	t.Helper()
	var out []string
	err := filepath.WalkDir(dir, func(path string, e os.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		b, err := os.ReadFile(path)
		name, _ := filepath.Rel(dir, path)
		out = append(out, name+"="+string(b))
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return strings.Join(out, " ")
}

const (
	backedUp = "notes.txt=first uploads/a.bin=aaaa"
	changed  = "new.txt=later notes.txt=second"
)

// change makes the live volume differ from the backup: a file rewritten, one added, one removed.
func change(t *testing.T, dir string) {
	t.Helper()
	writeFiles(t, dir, map[string]string{"notes.txt": "second", "new.txt": "later"})
	if err := os.RemoveAll(filepath.Join(dir, "uploads")); err != nil {
		t.Fatal(err)
	}
}

// takeBackup takes a backup of the volume and moves the clock on, so that the safety backup of a restore gets another key.
func (h *harness) takeBackup() string {
	h.t.Helper()
	if out, err := h.backup(); err != nil {
		h.t.Fatalf("%v\n%s", err, out)
	}
	keys := h.dest.keys()
	h.now = h.now.Add(time.Hour)
	return keys[len(keys)-1]
}

func (h *harness) restoreRecords() []string {
	entries, _ := os.ReadDir(filepath.Join(h.dataDir, restoresDir))
	var out []string
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

func (h *harness) restoreVolume(key string) store.JobRun {
	h.t.Helper()
	_, run, err := h.restore(RestoreRequest{Backup: key, Identity: h.id.String(), Overwrite: true, Confirm: shopRef.String()})
	if err != nil {
		h.t.Fatal(err)
	}
	return run
}

func TestAVolumeBackupMountsItReadOnlyAndStoresAnEncryptedArchive(t *testing.T) {
	h, _, _ := newVolumeHarness(t)
	out, err := h.backup()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	spec := h.eng.specsOf("volume-snapshot")[0]
	if spec.Binds[1] != shopVolume+":/src:ro" || spec.User != "0:0" || spec.NetworkMode != "none" {
		t.Errorf("container: %v %s %s", spec.Binds, spec.User, spec.NetworkMode)
	}
	key := "shop-db/shop-db-20261021T030000Z.tar.gz.age"
	if keys := h.dest.keys(); !slices.Equal(keys, []string{key}) {
		t.Fatalf("stored: %v", keys)
	}
	plain := filepath.Join(t.TempDir(), "archive")
	r, err := age.Decrypt(bytes.NewReader(h.dest.objects[key]), h.id)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r)
	if err := os.WriteFile(plain, b, 0o600); err != nil {
		t.Fatal(err)
	}
	if sum, err := volumesnap.Check(t.Context(), plain); err != nil || sum.Files != 2 || sum.Bytes != 9 {
		t.Errorf("the backup is the archive of the volume: %+v %v", sum, err)
	}
	if !strings.Contains(out, "2 files and 1 directories") {
		t.Errorf("output: %s", out)
	}
	if left := h.stagingLeft(); len(left) != 0 {
		t.Errorf("staging left: %v", left)
	}
}

func TestAFirstVolumeBackupThatCouldFillTheDiskIsRefused(t *testing.T) {
	h, _, _ := newVolumeHarness(t)
	before := freeSpace
	t.Cleanup(func() { freeSpace = before })
	freeSpace = func(string) (uint64, error) { return 17, nil } // the volume holds 9 bytes
	if _, err := h.backup(); err == nil || !strings.Contains(err.Error(), "not enough free space") {
		t.Fatalf("err = %v", err)
	}
	if n := len(h.eng.specsOf("volume-snapshot")); n != 0 || len(h.dest.keys()) != 0 {
		t.Fatalf("%d archives were made, stored %v", n, h.dest.keys())
	}
	freeSpace = func(string) (uint64, error) { return 18, nil }
	if out, err := h.backup(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}

func TestAVolumeThatDoesNotExistIsNotBackedUpAsAnEmptyOne(t *testing.T) {
	h, _, _ := newVolumeHarness(t)
	delete(h.eng.volumes, shopVolume)
	if _, err := h.backup(); err == nil || !strings.Contains(err.Error(), "does not exist yet") {
		t.Fatalf("%v", err)
	}
	if len(h.eng.specs) != 0 || len(h.dest.keys()) != 0 {
		t.Errorf("no container may mount it: %v", h.rec.list())
	}
}

func TestAVolumeRestoreStopsTheServicesSwapsTheFilesAndStartsThemAgain(t *testing.T) {
	h, services, dir := newVolumeHarness(t)
	// A reader of another project is left alone, and so is the same service of another environment.
	h.eng.services = append(h.eng.services,
		serviceContainer{Container: docker.Container{ID: "viewer", Name: "viewer"}, mounts: []docker.Mount{{Type: "volume", Name: shopVolume, ReadOnly: true}}},
		appContainer("staging", volumeMount("keelson-shop-staging-data")))
	key := h.takeBackup()
	change(t, dir)

	run := h.restoreVolume(key)
	if run.Status != store.JobSucceeded {
		t.Fatalf("%s\n%s", run.Detail, run.Output)
	}
	if got := filesIn(t, dir); got != backedUp {
		t.Errorf("restored: %s", got)
	}
	steps := h.rec.list()
	from := slices.Index(steps, "get "+key)
	want := []string{"get " + key, "list", "run volume-snapshot", "put shop-db/shop-db-20261021T040000Z-pre-restore.tar.gz.age", "list",
		"stop keelson-shop-app-production 10", "run volume-restore", "start keelson-shop-app-production"}
	if from < 0 || !slices.Equal(steps[from:], want) {
		t.Errorf("steps:\n got  %v\n want %v", steps[from:], want)
	}
	if services.heldRefs() != appRef.String() || services.releases != 1 {
		t.Errorf("held %q, released %d", services.heldRefs(), services.releases)
	}
	if left := h.restoreRecords(); len(left) != 0 {
		t.Errorf("record left: %v", left)
	}
	views, err := h.svc.Databases(t.Context())
	if err != nil || !slices.Equal(views[0].Services, []string{"app"}) {
		t.Errorf("the view says which services a restore stops: %+v %v", views, err)
	}
}

func TestAFailedVolumeRestoreKeepsTheFilesAndTheServicesRunning(t *testing.T) {
	cases := []struct {
		name   string
		breaks func(h *harness)
		want   string
	}{
		{"the backup cannot be fetched", func(h *harness) { h.dest.objects = map[string][]byte{} }, "fetch"},
		{"the safety backup cannot be stored", func(h *harness) { h.dest.putErr = errors.New("bucket is read-only") }, "nothing was overwritten"},
		{"the container cannot be stopped", func(h *harness) { h.eng.stopErr["keelson-shop-app-production"] = errors.New("cannot kill") }, "nothing was overwritten"},
		{"the swap fails", func(h *harness) { h.eng.swapCode = 1 }, "no space left on device"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h, services, dir := newVolumeHarness(t)
			key := h.takeBackup()
			change(t, dir)
			c.breaks(h)

			run := h.restoreVolume(key)
			if run.Status != store.JobFailed || !strings.Contains(run.Detail, c.want) {
				t.Fatalf("%s %q\n%s", run.Status, run.Detail, run.Output)
			}
			if got := filesIn(t, dir); got != changed {
				t.Errorf("the previous files are gone: %s", got)
			}
			if h.eng.stopped["keelson-shop-app-production"] {
				t.Errorf("the service is left stopped: %v", h.rec.list())
			}
			if left := h.restoreRecords(); len(left) != 0 || services.releases != 1 || h.svc.Busy(shopRef) {
				t.Errorf("record %v, released %d", left, services.releases)
			}
		})
	}
}

func TestFilesThatCannotBeSettledKeepTheServicesStoppedAndTheRecord(t *testing.T) {
	h, _, _ := newVolumeHarness(t)
	key := h.takeBackup()
	h.eng.swapCode, h.eng.recoverCode = 1, 1
	run := h.restoreVolume(key)
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "left stopped") {
		t.Fatalf("%q", run.Detail)
	}
	if !h.eng.stopped["keelson-shop-app-production"] || h.rec.has("start ") {
		t.Errorf("an application must not run on files in an unknown state: %v", h.rec.list())
	}
	if left := h.restoreRecords(); len(left) != 1 {
		t.Errorf("the next start needs the record: %v", left)
	}
}

func TestAContainerThatCannotBeStartedAgainIsTriedAtTheNextStart(t *testing.T) {
	h, _, dir := newVolumeHarness(t)
	key := h.takeBackup()
	change(t, dir)
	h.eng.startErr["keelson-shop-app-production"] = errors.New("port is already allocated")
	run := h.restoreVolume(key)
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "port is already allocated") || len(h.restoreRecords()) != 1 {
		t.Fatalf("%q %v", run.Detail, h.restoreRecords())
	}

	delete(h.eng.startErr, "keelson-shop-app-production")
	h.restart(t)
	if h.eng.stopped["keelson-shop-app-production"] || len(h.restoreRecords()) != 0 {
		t.Errorf("%v %v", h.rec.list(), h.restoreRecords())
	}
	if got := filesIn(t, dir); got != backedUp {
		t.Errorf("a completed swap stays: %s", got)
	}
}

// restart is the agent starting again: a new service that recovers the restores, and waits for that to end.
func (h *harness) restart(t *testing.T) *fakeServices {
	t.Helper()
	h.svc = h.newService()
	services := &fakeServices{}
	h.svc.SetServices(services)
	if err := h.svc.RecoverRestores(); err != nil {
		t.Fatal(err)
	}
	h.svc.wg.Wait()
	return services
}

func TestACrashBetweenStopAndStartIsRecoveredAtStart(t *testing.T) {
	h, _, dir := newVolumeHarness(t)
	// What the agent left: the container stopped, the swap half done (the old files aside, one new file in place).
	h.eng.stopped["keelson-shop-app-production"] = true
	work := filepath.Join(dir, volumesnap.LeftoverPrefix+"abc")
	writeFiles(t, work, map[string]string{"old/notes.txt": "first", "old/uploads/a.bin": "aaaa", "installing": "", "new/pending.txt": "x"})
	if err := os.RemoveAll(filepath.Join(dir, "uploads")); err != nil {
		t.Fatal(err)
	}
	writeFiles(t, dir, map[string]string{"notes.txt": "half restored"})
	b, _ := json.Marshal(interrupted{Run: "r1", Database: shopRef, Engine: engineVolume, Mount: shopVolume,
		Containers: []heldContainer{{Name: "keelson-shop-app-production", Service: appRef, Timeout: 10}}})
	writeFiles(t, filepath.Join(h.dataDir, restoresDir), map[string]string{"r1.json": string(b), "r2.json.tmp": "{"})

	services := h.restart(t)
	if got := filesIn(t, dir); got != backedUp {
		t.Errorf("the previous files are back: %s", got)
	}
	if h.eng.stopped["keelson-shop-app-production"] {
		t.Errorf("the container is started again: %v", h.rec.list())
	}
	if left := h.restoreRecords(); len(left) != 0 {
		t.Errorf("record left: %v", left)
	}
	if services.heldRefs() != appRef.String() || services.releases != 1 || h.svc.Busy(shopRef) {
		t.Errorf("held %q released %d", services.heldRefs(), services.releases)
	}
}

func TestARestoreThatCannotBeHadIsRefusedBeforeAnyRun(t *testing.T) {
	cases := []struct {
		name   string
		breaks func(h *harness, services *fakeServices)
		want   error
	}{
		{"another project writes to the volume", func(h *harness, _ *fakeServices) {
			h.eng.services = append(h.eng.services, serviceContainer{Container: docker.Container{ID: "other", Name: "other", Labels: model.Of("blog", "web", "production").Labels("app")}, mounts: []docker.Mount{volumeMount(shopVolume)}})
		}, ErrInUse},
		{"a job writes to the volume", func(h *harness, _ *fakeServices) {
			h.eng.services = append(h.eng.services, serviceContainer{Container: docker.Container{ID: "job", Name: "job", Labels: model.Of("shop", "cleanup", "production").Labels(model.RoleStep)}, mounts: []docker.Mount{volumeMount(shopVolume)}})
		}, ErrInUse},
		{"the service is being deployed", func(_ *harness, s *fakeServices) { s.busy = errBusyService }, errBusyService},
		{"a backup of it runs", func(h *harness, _ *fakeServices) { h.svc.backups[shopRef] = 1 }, ErrBackupBusy},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h, services, _ := newVolumeHarness(t)
			key := h.takeBackup()
			c.breaks(h, services)
			_, err := h.svc.Restore(t.Context(), RestoreRequest{Database: shopRef, Backup: key, Identity: h.id.String(), Overwrite: true, Confirm: shopRef.String()})
			if !errors.Is(err, c.want) {
				t.Fatalf("%v, want %v", err, c.want)
			}
			if runs := h.restoreRuns(); len(runs) != 0 || h.rec.has("stop ") || h.rec.has("run volume-restore") {
				t.Errorf("nothing may run: %v", h.rec.list())
			}
			h.svc.mu.Lock()
			held := h.svc.restoring[shopRef]
			h.svc.mu.Unlock()
			if held {
				t.Error("the database stays locked")
			}
		})
	}
}

var errBusyService = errors.New("a deployment is already running for this service")

func TestABackupWaitsWhileTheVolumeIsRestored(t *testing.T) {
	h, _, _ := newVolumeHarness(t)
	key := h.takeBackup()
	h.eng.hold, h.eng.reached, h.eng.holdKind = make(chan struct{}), make(chan struct{}), "volume-restore"
	if _, err := h.svc.Restore(t.Context(), RestoreRequest{Database: shopRef, Backup: key, Identity: h.id.String(), Overwrite: true, Confirm: shopRef.String()}); err != nil {
		t.Fatal(err)
	}
	<-h.eng.reached
	if err := h.svc.Backup(context.Background(), shopRef, func(string) {}); !errors.Is(err, ErrRestoreBusy) {
		t.Errorf("%v", err)
	}
	close(h.eng.hold)
	h.svc.wg.Wait()
}

func TestAVolumeIsProbedAndTestedByCountingAndHasNothingToBrowse(t *testing.T) {
	h, _, dir := newVolumeHarness(t)
	h.takeBackup()
	writeFiles(t, dir, map[string]string{"more.txt": "12345"})

	live, err := h.svc.Live(t.Context(), shopRef)
	if err != nil || live.Files != 3 || live.SizeBytes != 14 || live.ServerVersion != "" {
		t.Errorf("probe: %+v %v", live, err)
	}
	got, err := h.startTest(RestoreTestRequest{Identity: h.id.String()})
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"bytes:9/14", "files:2/3"}; got.Status != store.TestPassed || !slices.Equal(tablesString(got.Tables), want) {
		t.Errorf("%s %s %v", got.Status, got.Error, tablesString(got.Tables))
	}
	if _, err := h.svc.Explore(t.Context(), shopRef); !errors.Is(err, ErrEngineNotImplemented) {
		t.Errorf("explore: %v", err)
	}
}

func TestARestoreTestFailsOnAnEmptyArchiveOfAVolumeThatHasFiles(t *testing.T) {
	zero, two := int64(0), int64(2)
	if volumeVerdict([]store.TableCount{{Name: countFiles, BackupRows: &zero, LiveRows: &two}}) == nil {
		t.Error("an empty backup of a full volume passes")
	}
	if err := volumeVerdict([]store.TableCount{{Name: countFiles, BackupRows: &zero, LiveRows: &zero}}); err != nil {
		t.Errorf("an empty volume has an empty backup: %v", err)
	}
}
