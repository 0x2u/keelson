package databases

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

var stagingRef = model.Of("shop", "db", "staging")

// withStaging adds shop/db@staging: the harness's database with change applied, and loads it.
func (h *harness) withStaging(change func(*model.Database)) {
	spec := *h.spec
	change(&spec)
	h.instances = append(h.instances, databaseInstance(stagingRef, &spec))
	h.svc = h.newService()
}

// clone starts a clone and waits for it to end.
func (h *harness) clone(target model.Ref, req apitypes.CloneRequest) (store.JobRun, error) {
	h.t.Helper()
	id, err := h.svc.Clone(h.t.Context(), target, req)
	if err != nil {
		return store.JobRun{}, err
	}
	h.svc.wg.Wait()
	run, err := h.st.GetJobRun(h.t.Context(), id)
	if err != nil {
		h.t.Fatal(err)
	}
	return run, nil
}

func TestAClonedPostgresDatabaseIsDumpedSavedAndRestoredIntoTheTarget(t *testing.T) {
	h := newHarness(t, "version: 16", "")
	h.withStaging(func(d *model.Database) { d.Database = "shop_staging" })

	run, err := h.clone(stagingRef, apitypes.CloneRequest{From: shopRef})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != store.JobSucceeded || run.Ref != stagingRef || run.Trigger != TriggerClone {
		t.Fatalf("%+v", run)
	}
	want := []string{"run pg_dump", "run pg_restore --list", "run pg_restore read", // the source
		"run pg_dump", "run pg_restore --list", "run pg_restore read", "put shop-db-staging/shop-db-staging-20261021T030000Z-pre-restore.dump.age", // the target saved
		"run pg_restore", "run psql counts"}
	got := slices.DeleteFunc(h.rec.list(), func(s string) bool { return s == "list" })
	if !slices.Equal(got, want) {
		t.Errorf("steps:\n got  %v\n want %v", got, want)
	}
	dumps := h.eng.specsOf("pg_dump")
	if !strings.Contains(strings.Join(dumps[0].Cmd, " "), "-d shop ") || !strings.Contains(strings.Join(dumps[1].Cmd, " "), "-d shop_staging") {
		t.Errorf("source then target: %v %v", dumps[0].Cmd, dumps[1].Cmd)
	}
	restore := strings.Join(h.eng.specsOf("pg_restore")[0].Cmd, " ")
	if !strings.Contains(restore, "-d shop_staging") || !strings.Contains(restore, "--clean") || !strings.Contains(restore, "--single-transaction") {
		t.Errorf("restore: %s", restore)
	}
	// It is a restore of the target, not one of its backups.
	if runs, _ := h.svc.Restores(t.Context(), stagingRef, 10); len(runs) != 1 {
		t.Errorf("restores: %+v", runs)
	}
	views, _ := h.svc.Databases(t.Context())
	for _, v := range views {
		if v.Backup.LastRun != nil {
			t.Errorf("a clone is not a backup run: %+v", v.Backup.LastRun)
		}
	}
	if left := h.stagingLeft(); len(left) != 0 || h.svc.Busy(shopRef) || h.svc.Busy(stagingRef) {
		t.Errorf("left: %v", left)
	}
}

func TestACloneFromABackupDoesNotReadTheSourceDatabase(t *testing.T) {
	h := newHarness(t, "version: 16", "")
	h.withStaging(func(d *model.Database) { d.Database = "shop_staging" })
	key := h.seed(testNow.Add(-24*time.Hour), h.id)

	run, err := h.clone(stagingRef, apitypes.CloneRequest{From: shopRef, Backup: key, Identity: h.id.String()})
	if err != nil || run.Status != store.JobSucceeded {
		t.Fatalf("%v %s", err, run.Detail)
	}
	if !h.rec.has("get "+key) || len(h.eng.specsOf("pg_dump")) != 1 {
		t.Errorf("only the target is dumped: %v", h.rec.list())
	}
}

func TestANewerSourceIsNotClonedIntoAnOlderServer(t *testing.T) {
	h := newHarness(t, "version: 17", "")
	h.withStaging(func(d *model.Database) { d.Database, d.Version = "shop_staging", 16 })
	run, err := h.clone(stagingRef, apitypes.CloneRequest{From: shopRef})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "nothing was changed") || len(h.eng.specs) != 0 {
		t.Errorf("%q %v", run.Detail, h.rec.list())
	}
}

func TestACloneThatCannotSaveItsTargetOverwritesNothing(t *testing.T) {
	h := newHarness(t, "version: 16", "")
	h.withStaging(func(d *model.Database) { d.Database = "shop_staging" })
	h.dest.putErr = errors.New("bucket is read-only")
	run, err := h.clone(stagingRef, apitypes.CloneRequest{From: shopRef})
	if err != nil {
		t.Fatal(err)
	}
	if run.Status != store.JobFailed || !strings.Contains(run.Detail, "nothing was overwritten") || h.rec.has("run pg_restore\x00") || len(h.eng.specsOf("pg_restore")) != 0 {
		t.Errorf("%q %v", run.Detail, h.rec.list())
	}
}

func TestCloneRefusals(t *testing.T) {
	cases := []struct {
		name    string
		staging func(*model.Database)
		target  model.Ref
		req     apitypes.CloneRequest
		want    string
	}{
		{"onto itself", nil, shopRef, apitypes.CloneRequest{From: shopRef}, "onto itself"},
		{"another engine", func(d *model.Database) { d.Engine, d.Path = "sqlite", "/srv/app.db" }, stagingRef, apitypes.CloneRequest{From: shopRef}, "same engine"},
		{"a volume into postgres", func(d *model.Database) { d.Engine, d.Volume = "volume", "data" }, shopRef, apitypes.CloneRequest{From: stagingRef}, "same engine"},
		{"a target without backups", func(d *model.Database) { d.Database, d.Backups = "shop_staging", nil }, stagingRef, apitypes.CloneRequest{From: shopRef}, "no backup section"},
		{"the same database twice", func(*model.Database) {}, stagingRef, apitypes.CloneRequest{From: shopRef}, "the same data"},
		{"a backup of a source without backups", func(d *model.Database) { d.Database, d.Backups = "shop_staging", nil }, shopRef, apitypes.CloneRequest{From: stagingRef, Backup: "x"}, "no backup of it"},
		{"the backup of another database", func(d *model.Database) { d.Database = "shop_staging" }, stagingRef, apitypes.CloneRequest{From: shopRef, Backup: BackupKey("shop-db-staging", testNow)}, "not the key of a backup of shop/db@production"},
		{"no key for the backup", func(d *model.Database) { d.Database = "shop_staging" }, stagingRef, apitypes.CloneRequest{From: shopRef, Backup: BackupKey(shopName, testNow)}, "age secret key"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h := newHarness(t, "version: 16", "")
			if c.staging != nil {
				h.withStaging(c.staging)
			}
			_, err := h.svc.Clone(t.Context(), c.target, c.req)
			var bad *RequestError
			if !errors.As(err, &bad) || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("want a request error with %q, got %v", c.want, err)
			}
			if len(h.rec.list()) != 0 || h.svc.Busy(c.target) {
				t.Errorf("nothing may start: %v", h.rec.list())
			}
		})
	}
	h := newHarness(t, "version: 16", "")
	if _, err := h.svc.Clone(t.Context(), shopRef, apitypes.CloneRequest{From: ghostRef}); !errors.Is(err, ErrUnknownDatabase) {
		t.Errorf("unknown source: %v", err)
	}
}

func TestAClonedVolumeHoldsTheSourcesFiles(t *testing.T) {
	h, _, dir := newVolumeHarness(t)
	h.withStaging(func(*model.Database) {})
	services := &fakeServices{}
	h.svc.SetServices(services)
	target := t.TempDir()
	h.eng.volumes["keelson-shop-staging-data"] = target
	writeFiles(t, target, map[string]string{"staging-only.txt": "x"})

	run, err := h.clone(stagingRef, apitypes.CloneRequest{From: shopRef})
	if err != nil || run.Status != store.JobSucceeded {
		t.Fatalf("%v %s\n%s", err, run.Detail, run.Output)
	}
	if got := filesIn(t, target); got != backedUp {
		t.Errorf("target: %s", got)
	}
	if got := filesIn(t, dir); got != backedUp {
		t.Errorf("the source is only read: %s", got)
	}
	// The source's service keeps running: only what mounts the target would be stopped, and nothing of staging runs.
	if h.rec.has("stop ") || !h.rec.has("put shop-db-staging/") {
		t.Errorf("%v", h.rec.list())
	}
}
