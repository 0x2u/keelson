package api

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/confmgr"
	"github.com/0x2u/keelson/agent/internal/databases"
	"github.com/0x2u/keelson/agent/internal/deploy"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/explore"
	"github.com/0x2u/keelson/agent/internal/hostcheck"
	"github.com/0x2u/keelson/agent/internal/imagescan"
	"github.com/0x2u/keelson/agent/internal/imagewatch"
	"github.com/0x2u/keelson/agent/internal/jobs"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
	"github.com/0x2u/keelson/agent/internal/sysinfo"
)

const (
	testToken  = "0123456789abcdef0123456789abcdef"
	testSecret = "fedcba9876543210fedcba9876543210"
	// secretValue is a value the tests write as a secret and then look for in every answer.
	secretValue = "S3CRET-VALUE-MUST-NEVER-COME-BACK"
	identityKey = "AGE-SECRET-KEY-MUST-NEVER-COME-BACK"
)

const serverYAML = `schema: 2
kind: server
server: node-a
connections:
  telegram/ops: {type: telegram, chat_id: "42"}
  s3/backups: {type: s3, bucket: bk, access_key_id: AKIA}
notifications:
  channels: [telegram/ops]
observed:
  - container: legacy
`

const shopYAML = `schema: 2
project: shop
secrets: [API_KEY, K_A, K_B, K_C]
environments:
  production: {}
  staging:
    from: production
    routes: [{host: staging.shop.example.com, to: web}]
  previews:
    from: staging
    per: pull_request
    ttl: 7d
    max: 3
    routes: [{host: "pr-{pr}.shop.example.com", to: web}]
services:
  web:
    kind: container
    image: nginx:1
    secrets: [API_KEY]
    uses: [{database: db, env: DATABASE_URL}]
    run: {port: 80}
  tick:
    kind: job
    schedule: "*/5 * * * *"
    http: {url: "http://web/tick"}
  db:
    kind: database
    engine: postgres
    managed: true
    backups:
      schedule: "0 3 * * *"
      recipients: [age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq]
      destinations: [{local: /var/backups}]
routes:
  - {host: shop.example.com, to: web}
`

var webRef = model.Of("shop", "web", "production")
var dbRef = model.Of("shop", "db", "production")
var tickRef = model.Of("shop", "tick", "production")

// ---- fakes

type fakeEngine struct {
	st *store.Store
	mu sync.Mutex
	// calls records what was asked, as "verb ref".
	calls []string
	// err is returned by every operation when set.
	err error
	// stopErr is what StopService answers.
	stopErr error
	// stale marks the services reported stale.
	stale map[model.Ref]bool
	// lastDeploy is the request of the last Deploy.
	lastDeploy deploy.Request
	// adoptErr makes the in-place adoption fail after the file was written.
	adoptErr error
	// unsynced makes the proxy report that it does not serve what the agent generates.
	unsynced bool
	// unused are the images a clean up may remove, durations what the deployments took.
	unused    []docker.StoredImage
	durations []deploy.DurationCounts
}

func (f *fakeEngine) UnusedImages(context.Context, []docker.StoredImage) ([]docker.StoredImage, error) {
	return f.unused, nil
}

func (f *fakeEngine) CleanUp(_ context.Context, _ []docker.StoredImage, ids []string, cache bool) (deploy.Cleaned, error) {
	if err := f.call(fmt.Sprintf("cleanup %v %v", ids, cache)); err != nil {
		return deploy.Cleaned{}, err
	}
	return deploy.Cleaned{Images: len(ids), ImageBytes: 100, CacheBytes: 200}, nil
}

func (f *fakeEngine) Durations() []deploy.DurationCounts { return f.durations }

func (f *fakeEngine) call(s string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, s)
	return f.err
}

func (f *fakeEngine) count(prefix string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, c := range f.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func (f *fakeEngine) newDeployment(ctx context.Context, ref model.Ref, version, trigger, actor string) (string, <-chan struct{}, error) {
	id := store.NewID()
	err := f.st.CreateDeployment(ctx, store.Deployment{ID: id, Ref: ref, Kind: "container", Version: version, Trigger: trigger, Actor: actor, CreatedAt: time.Now().UTC()})
	done := make(chan struct{})
	close(done)
	return id, done, err
}

func (f *fakeEngine) Deploy(ctx context.Context, ref model.Ref, req deploy.Request) (string, <-chan struct{}, error) {
	if err := f.call("deploy " + ref.String()); err != nil {
		return "", nil, err
	}
	f.mu.Lock()
	f.lastDeploy = req
	f.mu.Unlock()
	return f.newDeployment(ctx, ref, firstNonEmpty(req.Tag, req.Version, "nginx:1"), req.Trigger, req.Actor)
}
func (f *fakeEngine) Cancel(_ context.Context, id, _ string) error  { return f.call("cancel " + id) }
func (f *fakeEngine) Approve(_ context.Context, id, _ string) error { return f.call("approve " + id) }
func (f *fakeEngine) Reject(_ context.Context, id, _ string) error  { return f.call("reject " + id) }
func (f *fakeEngine) Retry(ctx context.Context, id, actor string) (string, <-chan struct{}, error) {
	if err := f.call("retry " + id); err != nil {
		return "", nil, err
	}
	return f.newDeployment(ctx, webRef, "nginx:1", "retry", actor)
}
func (f *fakeEngine) Rollback(ctx context.Context, ref model.Ref, actor string) (string, <-chan struct{}, error) {
	if err := f.call("rollback " + ref.String()); err != nil {
		return "", nil, err
	}
	return f.newDeployment(ctx, ref, "nginx:0", "rollback", actor)
}
func (f *fakeEngine) Promote(ctx context.Context, from model.Ref, to, actor string) (string, <-chan struct{}, error) {
	if err := f.call("promote " + from.String() + " " + to); err != nil {
		return "", nil, err
	}
	return f.newDeployment(ctx, model.Of(from.Project, from.Service, to), "nginx:1", "promotion", actor)
}
func (f *fakeEngine) StartService(_ context.Context, ref model.Ref) error {
	return f.call("start " + ref.String())
}
func (f *fakeEngine) StopService(_ context.Context, ref model.Ref) error {
	return cmp.Or(f.call("stop "+ref.String()), f.stopErr)
}
func (f *fakeEngine) RestartService(_ context.Context, ref model.Ref) error {
	return f.call("restart " + ref.String())
}

func (f *fakeEngine) status(ref model.Ref, kind string) deploy.ServiceStatus {
	st := deploy.ServiceStatus{Ref: ref, Kind: kind, State: deploy.StateLive, Version: "nginx:1", Stale: f.stale[ref]}
	if ds, _ := f.st.ListDeployments(context.Background(), store.DeploymentFilter{Project: ref.Project, Service: ref.Service, Env: ref.Env}, "", 1); len(ds.Items) > 0 {
		d := ds.Items[0]
		st.LastDeployment = &d
	}
	return st
}

func (f *fakeEngine) Status(context.Context) ([]deploy.ServiceStatus, error) {
	return []deploy.ServiceStatus{f.status(webRef, "container"), f.status(tickRef, "job"), f.status(dbRef, "database")}, f.err
}
func (f *fakeEngine) StatusOf(_ context.Context, ref model.Ref) (deploy.ServiceStatus, error) {
	return f.status(ref, "container"), nil
}
func (f *fakeEngine) PutPreview(ctx context.Context, project, template string, pr int, req deploy.Request) (deploy.PreviewResult, error) {
	if err := f.call("preview " + project + " " + strconv.Itoa(pr) + " " + req.SHA); err != nil {
		return deploy.PreviewResult{}, err
	}
	env := model.PreviewEnvName(pr)
	now := time.Now().UTC()
	if _, err := f.st.UpsertEnvironment(ctx, store.Environment{Project: project, Name: env, Template: template, Key: strconv.Itoa(pr), Domain: "pr.example.com", Version: "sha", ExpiresAt: now.Add(time.Hour)}, now); err != nil {
		return deploy.PreviewResult{}, err
	}
	id, _, err := f.newDeployment(ctx, model.Of(project, "web", env), "nginx:1", "preview", req.Actor)
	return deploy.PreviewResult{DeploymentIDs: []string{id}, Env: env}, err
}
func (f *fakeEngine) RemovePreview(ctx context.Context, project, template string, pr int) error {
	if err := f.call("unpreview " + project + " " + strconv.Itoa(pr)); err != nil {
		return err
	}
	return f.st.DeleteEnvironment(ctx, project, model.PreviewEnvName(pr))
}
func (f *fakeEngine) RemoveProject(_ context.Context, project string) error {
	return f.call("remove " + project)
}
func (f *fakeEngine) ImagePlans(context.Context) ([]deploy.ImagePlan, error) {
	return []deploy.ImagePlan{{
		Ref: webImage.UsedBy[0].Ref, Policy: "patch", Status: apitypes.PolicyScheduled, Version: "web:v2.0.1@sha256:" + strings.Repeat("d", 64),
		At: time.Date(2026, 12, 26, 3, 0, 0, 0, time.UTC),
	}}, f.err
}
func (f *fakeEngine) Observed(context.Context) ([]deploy.ObservedContainer, error) {
	return []deploy.ObservedContainer{{Name: "legacy", ID: "c-legacy", Image: "redis:7", State: "running", Status: "Up"}, {Name: "ghost", Missing: true}}, f.err
}
func (f *fakeEngine) Adopt(_ context.Context, container, project, service string) (deploy.AdoptSuggestion, error) {
	if err := f.call("adopt " + container); err != nil {
		return deploy.AdoptSuggestion{}, err
	}
	return deploy.AdoptSuggestion{Ref: model.Of(project, service, "production"), Container: container, YAML: "kind: container\nimage: redis:7\n"}, nil
}
func (f *fakeEngine) AdoptInPlace(ctx context.Context, container string, ref model.Ref) error {
	if err := f.call("adopt-in-place " + container + " " + ref.String()); err != nil {
		return err
	}
	if f.adoptErr != nil {
		return f.adoptErr
	}
	return f.st.SetServiceState(ctx, store.ServiceState{Ref: ref, Kind: "container", Version: "redis:7", Container: container, Detail: []byte(`{"adopted":true,"id":"c-` + container + `"}`)}, time.Now())
}
func (f *fakeEngine) View(context.Context) (*deploy.ProxyView, error) {
	ok := true
	v := &deploy.ProxyView{Routes: []deploy.RouteView{{Service: webRef, Version: "nginx:1", Running: true}}}
	if f.unsynced {
		ok = false
	}
	v.Where, v.Generated, v.InSync = "localhost:2019", "{}", &ok
	v.Routes[0].Hosts, v.Routes[0].Kind, v.Routes[0].Target = []string{"shop.example.com"}, "upstream", "127.0.0.1:9000"
	return v, nil
}
func (f *fakeEngine) ExportVersion(_ context.Context, ref model.Ref, version string, w io.Writer) error {
	if err := f.call("export " + ref.String() + " " + version); err != nil {
		return err
	}
	_, err := w.Write([]byte("ARCHIVE-BYTES"))
	return err
}
func (f *fakeEngine) ImportVersion(_ context.Context, ref model.Ref, version string, r io.Reader, sum string) error {
	if err := f.call("import " + ref.String() + " " + version + " " + sum); err != nil {
		return err
	}
	_, err := io.Copy(io.Discard, r)
	return err
}

type fakeDocker struct {
	block bool
	// logLines is what a container wrote; two lines when nil.
	logLines []docker.LogLine
}

func (f *fakeDocker) Info(context.Context) (*docker.EngineInfo, error) {
	return &docker.EngineInfo{Name: "docker", Version: "27", OSType: "linux", Arch: "amd64", RootDir: "/var/lib/docker", Running: 1}, nil
}
func (f *fakeDocker) DiskUsage(context.Context) (*docker.DiskUsage, error) {
	return &docker.DiskUsage{}, nil
}
func (f *fakeDocker) ListByLabel(_ context.Context, label string) ([]docker.Container, error) {
	if label != model.LabelProject+"=shop" {
		return nil, nil
	}
	return []docker.Container{
		{ID: "other", State: "running", Labels: webRef.Labels(model.RoleService)},
		{ID: "prev", State: "running", Labels: webRef.Labels(model.RolePrevious)},
		{ID: "web-1", State: "running", Created: 9, Labels: webRef.Labels(model.RoleService)},
	}[1:], nil
}
func (f *fakeDocker) ListContainers(context.Context, bool) ([]docker.Container, error) {
	return nil, nil
}
func (f *fakeDocker) Inspect(_ context.Context, id string) (*docker.Detail, error) {
	return &docker.Detail{ID: id, Name: id, Created: time.Now(), RestartPolicy: "always", Networks: []string{"bridge"},
		Mounts: []docker.Mount{{Type: "volume", Name: "data", Destination: "/data"}}}, nil
}
func (f *fakeDocker) Logs(ctx context.Context, id string, opt docker.LogOptions, fn func(docker.LogLine) error) error {
	lines := f.logLines
	if lines == nil {
		lines = []docker.LogLine{{Time: time.Now(), Stream: "stdout", Line: "hello"}, {Time: time.Now(), Stream: "stderr", Line: "oops"}}
	}
	for _, l := range lines {
		if err := fn(l); err != nil {
			return err
		}
	}
	if f.block && opt.Follow {
		<-ctx.Done()
		return ctx.Err()
	}
	return nil
}
func (f *fakeDocker) Stats(_ context.Context, _ string, fn func(docker.Stats) error) error {
	for i := 1; i <= 2; i++ {
		if err := fn(docker.Stats{Time: time.Now(), CPUPercent: float64(i)}); err != nil {
			return err
		}
	}
	return nil
}

type fakeJobs struct{ st *store.Store }

func (f *fakeJobs) Jobs(context.Context) ([]jobs.Status, error) {
	next := time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC) // fixed: a clock that moves would change every answer, and its ETag
	return []jobs.Status{{Ref: tickRef, Schedule: "*/5 * * * *", Kind: jobs.KindHTTP, NextRun: &next}, {Ref: dbRef, Kind: jobs.KindBackup, Schedule: "0 3 * * *"}}, nil
}
func (f *fakeJobs) Run(ctx context.Context, ref model.Ref, trigger string) (string, <-chan struct{}, error) {
	if ref != tickRef && ref != dbRef {
		return "", nil, jobs.ErrUnknownJob
	}
	id := store.NewID()
	done := make(chan struct{})
	close(done)
	return id, done, f.st.CreateJobRun(ctx, store.JobRun{ID: id, Ref: ref, Trigger: trigger, Status: store.JobRunning, StartedAt: time.Now().UTC()})
}
func (f *fakeJobs) Runs(ctx context.Context, ref model.Ref, cursor string, limit int) (store.Page[store.JobRun], error) {
	return f.st.JobRuns(ctx, ref, cursor, limit)
}

const serverBackupKey = "_server/test-20260101T040000Z.tar.gz.age"

type fakeDatabases struct{ st *store.Store }

func (f *fakeDatabases) Backups(context.Context, model.Ref) ([]databases.Backup, error) {
	now := time.Now().UTC()
	return []databases.Backup{{Key: "db/b2", Name: "b2", SizeBytes: 9, CreatedAt: now}, {Key: "db/b1", Name: "b1", SizeBytes: 8, CreatedAt: now.Add(-time.Hour), Kind: databases.KindPreDeploy}}, nil
}
func (f *fakeDatabases) Live(context.Context, model.Ref) (databases.Live, error) {
	return databases.Live{ServerVersion: "16.1", SizeBytes: 1234, ClientImage: "postgres:16"}, nil
}
func (f *fakeDatabases) Databases(context.Context) ([]databases.View, error) {
	return []databases.View{{Ref: dbRef, Engine: "postgres", Host: "keelson-postgres", Port: 5432, Database: "shop-db", User: "shop-db", Version: 16, HasPassword: true, Managed: true,
		Backup: &databases.BackupView{Schedule: "0 3 * * *", Keep: 7, Recipients: 1}}}, nil
}
func (f *fakeDatabases) Restore(_ context.Context, req databases.RestoreRequest) (databases.RestoreStarted, error) {
	if req.Identity == "" {
		return databases.RestoreStarted{}, &databases.RequestError{Msg: "the identity is empty"}
	}
	return databases.RestoreStarted{RunID: "run-1", Target: "shop-db_restore_20260101"}, nil
}
func (f *fakeDatabases) StartRestoreTest(_ context.Context, req databases.RestoreTestRequest) (store.RestoreTest, error) {
	return store.RestoreTest{ID: "t1", Ref: req.Database, Backup: "db/b2"}, nil
}
func (f *fakeDatabases) RestoreTests(ctx context.Context, ref model.Ref, limit int) ([]store.RestoreTest, error) {
	return []store.RestoreTest{{ID: "t1", Ref: ref, Backup: "db/b2", StartedAt: time.Now().UTC(), Status: store.TestPassed, Tables: []store.TableCount{}}}, nil
}
func (f *fakeDatabases) VerifyKey(_ context.Context, _ model.Ref, identity, _ string) (databases.KeyCheck, error) {
	if identity == identityKey {
		return databases.KeyCheck{OK: true, Backup: "db/b2", BackupTime: time.Now()}, nil
	}
	return databases.KeyCheck{Reason: databases.ReasonWrongKey}, nil
}
func (f *fakeDatabases) ServerBackupState() apitypes.ServerBackups {
	at := time.Now().UTC()
	run := &apitypes.ServerBackupRun{StartedAt: at, EndedAt: at, OK: true, Key: serverBackupKey, SizeBytes: 9, Projects: 1}
	return apitypes.ServerBackups{Scheduled: true, Schedule: "0 4 * * *", Keep: 14, Recipients: 1, Destinations: []string{"s3/backups"}, OffServer: true, LastRun: run, LastSuccess: run, Items: []apitypes.ServerBackup{}}
}
func (f *fakeDatabases) ServerBackups(context.Context) (apitypes.ServerBackups, error) {
	out := f.ServerBackupState()
	out.Items = append(out.Items, apitypes.ServerBackup{Key: serverBackupKey, Server: "test", CreatedAt: time.Now().UTC(), SizeBytes: 9})
	return out, nil
}
func (f *fakeDatabases) StoreDashboardBackup(_ context.Context, p apitypes.DashboardBackupParams, body io.Reader) (apitypes.DashboardBackup, error) {
	b, err := io.ReadAll(body)
	if err != nil {
		return apitypes.DashboardBackup{}, err
	}
	return apitypes.DashboardBackup{Key: fmt.Sprintf("_dashboard/%s:%d:%s", p.Name, p.Keep, b), SizeBytes: int64(len(b)), Destinations: []string{"s3/backups"}, OffServer: true}, nil
}
func (f *fakeDatabases) RecoveryDrill() apitypes.RecoveryDrill {
	at := time.Now().UTC()
	return apitypes.RecoveryDrill{StartedAt: &at, EndedAt: &at, Lines: []apitypes.RecoveryLine{{Kind: apitypes.RecoveryServer, State: apitypes.RecoveryLost, Detail: "never backed up"}}}
}
func (f *fakeDatabases) StartRecoveryDrill(identity string) (apitypes.RecoveryDrill, error) {
	if identity != identityKey {
		return apitypes.RecoveryDrill{}, &databases.RequestError{Msg: "not a key"}
	}
	at := time.Now().UTC()
	return apitypes.RecoveryDrill{Running: true, StartedAt: &at, Lines: []apitypes.RecoveryLine{}}, nil
}
func (f *fakeDatabases) BackupServer(context.Context) (apitypes.ServerBackupRun, error) {
	return *f.ServerBackupState().LastRun, nil
}
func (f *fakeDatabases) RestoreServer(_ context.Context, q apitypes.ServerRestoreRequest, _ string) (apitypes.ServerRestore, []string, error) {
	if q.Identity != identityKey {
		return apitypes.ServerRestore{}, nil, &databases.RequestError{Msg: "this key does not open the backup"}
	}
	return apitypes.ServerRestore{Server: "test", TakenAt: time.Now().UTC(), Projects: []apitypes.RestoredProject{{Name: "shop", State: apitypes.RestoredNew}}, Kept: []string{}, Connections: []string{}, Serving: []apitypes.ServedVersion{}, Issues: []model.Issue{}, Applied: q.Apply}, []string{"shop"}, nil
}
func (f *fakeDatabases) Explore(context.Context, model.Ref) (apitypes.DatabaseOverview, error) {
	return apitypes.DatabaseOverview{Engine: "postgres", ServerVersion: "16.1", Tables: []apitypes.ExploreTable{{Schema: "public", Name: "customers", Kind: apitypes.TableKindTable, Rows: 2, RowCount: apitypes.RowsEstimated}}}, nil
}
func (f *fakeDatabases) ExploreRows(_ context.Context, _ model.Ref, q apitypes.ExploreRowsRequest) (apitypes.ExploreRows, error) {
	if q.Table != "customers" {
		return apitypes.ExploreRows{}, explore.ErrUnknownTable
	}
	if q.Limit > explore.MaxLimit {
		return apitypes.ExploreRows{}, &explore.RequestError{Msg: "limit is 1 to 200"}
	}
	email := "a@x.fr"
	return apitypes.ExploreRows{Schema: "public", Table: "customers", Columns: []apitypes.ExploreColumn{{Name: "email"}}, Rows: [][]apitypes.ExploreCell{{{Value: &email}}}, Revealed: q.Reveal}, nil
}

// fakeImages has one image, scanned, with one critical vulnerability an update fixes; state changes what it answers.
type fakeImages struct{ state func(*imagescan.State) }

var webImage = imagescan.Report{
	ID: strings.Repeat("a", 64), Image: "web:v2", OS: "alpine 3.23", ScannedAt: time.Date(2026, 12, 24, 22, 0, 0, 0, time.UTC),
	Found: map[imagescan.Severity]int{imagescan.Critical: 3}, Fixable: map[imagescan.Severity]int{imagescan.Critical: 1},
	UsedBy: []imagescan.User{{Container: "shop-web-2", Ref: webRef}, {Container: "tool"}},
}

func (f *fakeImages) State() imagescan.State {
	st := imagescan.State{Enabled: true, Every: 24 * time.Hour, Images: []imagescan.Report{webImage}}
	if f.state != nil {
		f.state(&st)
	}
	return st
}

func (f *fakeImages) Report(id string) (imagescan.Report, error) {
	if id != webImage.ID {
		return imagescan.Report{}, imagescan.ErrNotFound
	}
	r := webImage
	r.Findings = []imagescan.Finding{{ID: "CVE-1", Severity: imagescan.Critical, Package: "openssl", Installed: "3.0", Fixed: "3.1"}}
	r.Truncated = true
	return r, nil
}

// fakeImageUpdates has an image with an update, one run by digest and one of no registry.
type fakeImageUpdates struct{}

func (fakeImageUpdates) State() imagewatch.State {
	at := time.Date(2026, 12, 24, 22, 0, 0, 0, time.UTC)
	return imagewatch.State{Enabled: true, Every: 24 * time.Hour, Images: []imagewatch.Image{
		{ID: webImage.ID, Name: "web:v2", UsedBy: webImage.UsedBy, CheckedAt: at, Rebuilt: true, Newer: "v3"},
		{ID: strings.Repeat("b", 64), Name: "db@sha256:" + strings.Repeat("b", 64), Pinned: true},
		{ID: strings.Repeat("c", 64), Name: "tool:here", CheckedAt: at, Unlisted: true},
	}}
}

type fakePostgres struct{}

func (fakePostgres) Status(context.Context) (platformdb.Status, error) {
	return platformdb.Status{Exists: true, State: "running", Running: true, Container: platformdb.Container, Databases: []platformdb.StatusDatabase{{Ref: dbRef, Name: "shop-db"}}}, nil
}
func (fakePostgres) StartUpdate(context.Context) error               { return nil }
func (fakePostgres) RotatePassword(context.Context, model.Ref) error { return nil }
func (fakePostgres) StartUpgrade(context.Context, int, bool) error   { return nil }
func (fakePostgres) Revert(context.Context, int) error               { return nil }
func (fakePostgres) DropPrevious(context.Context) error              { return nil }

type fakeMySQL struct{ DatabaseServer }

func (fakeMySQL) Manages(model.Ref) bool { return false }
func (fakeMySQL) Status(context.Context) (platformdb.Status, error) {
	return platformdb.Status{Exists: true, State: "running", Running: true, Container: platformdb.MySQL.Container, Image: platformdb.MySQLImage,
		Update: &platformdb.Update{From: "8.4.6", To: "8.4.7", Phase: platformdb.UpdateDone, StartedAt: time.Unix(1, 0), EndedAt: time.Unix(20, 0), AwaySeconds: 12}}, nil
}

type fakeNotifier struct {
	records []notify.Record
	told    []notify.Event
}

func (f *fakeNotifier) Tell(e notify.Event) []string {
	f.told = append(f.told, e)
	return []string{"telegram/ops"}
}

func (f *fakeNotifier) Events(int) []notify.Record { return f.records }
func (f *fakeNotifier) Test(context.Context) ([]notify.ChannelResult, error) {
	return []notify.ChannelResult{{Channel: "telegram", Connection: "telegram/ops", OK: true}}, nil
}

// syncBuffer is a log destination that the request goroutines and the test read and write at once.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// ---- the rig

type rig struct {
	t       *testing.T
	srv     *httptest.Server
	api     *Server
	st      *store.Store
	cfg     *confmgr.Manager
	sec     *secrets.Store
	eng     *fakeEngine
	notes   *fakeNotifier
	docker  *fakeDocker
	dir     string
	changed int
	stamps  atomic.Int64
	deps    Deps
	logs    *syncBuffer
}

type rigOption func(*rig)

// newRig starts an API over a real store, configuration manager and secrets store on temporary directories, with fakes for
// the engine and what it drives.
func newRig(t *testing.T, opts ...rigOption) *rig {
	t.Helper()
	dir := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.WriteFile(filepath.Join(dir, "server.yaml"), []byte(serverYAML), 0o644))
	must(os.MkdirAll(filepath.Join(dir, "projects.d"), 0o755))
	must(os.WriteFile(filepath.Join(dir, "projects.d", "shop.yaml"), []byte(shopYAML), 0o644))
	st, err := store.Open(filepath.Join(t.TempDir(), "a.db"))
	must(err)
	t.Cleanup(func() { st.Close() })
	mgr, err := confmgr.Open(dir, st, slog.New(slog.NewTextHandler(io.Discard, nil)))
	must(err)
	sec, err := secrets.Open(t.TempDir(), []byte(testSecret))
	must(err)

	r := &rig{t: t, st: st, cfg: mgr, sec: sec, dir: dir, docker: &fakeDocker{}, logs: &syncBuffer{},
		notes: &fakeNotifier{records: []notify.Record{
			{Event: notify.Event{Type: notify.EventDeploymentFailed, Severity: "critical", Server: "node-a", Ref: webRef, Time: time.Now(), Title: "failed"}, Status: notify.StatusDelivered, Seq: 2},
			{Event: notify.Event{Type: notify.EventServiceDown, Severity: "warning", Server: "node-a", Ref: webRef, Time: time.Now(), Title: "down"}, Status: notify.StatusFailed, FailedChannels: []string{"telegram/ops"}, Seq: 1},
		}}}
	r.eng = &fakeEngine{st: st, stale: map[model.Ref]bool{}}
	r.deps = Deps{
		Token: testToken, DeploySecret: testSecret, Version: "test", Logger: slog.New(slog.NewTextHandler(r.logs, nil)),
		Store: st, Config: mgr, Secrets: sec, Engine: r.eng, Docker: r.docker, Jobs: &fakeJobs{st: st}, Databases: &fakeDatabases{st: st},
		Postgres: fakePostgres{}, MySQL: fakeMySQL{fakePostgres{}}, Notifier: r.notes, DataDir: t.TempDir(), PastLogs: pastlogs.New(filepath.Join(t.TempDir(), "logs")), Images: &fakeImages{}, ImageUpdates: fakeImageUpdates{}, Sites: fakeSites{},
		OnConnectionsChanged: func() { r.changed++ },
		Host:                 func(...string) sysinfo.Host { return sysinfo.Host{CPUs: 4} },
		// An empty folder as the machine: nothing is run and nothing of the test machine is read.
		HostCheck: &hostcheck.Checker{Root: t.TempDir(), Now: time.Now, TTL: time.Minute,
			Run: func(context.Context, ...string) (string, error) { return "", nil }},
	}
	for _, o := range opts {
		o(r)
	}
	r.start()
	return r
}

func (r *rig) start() {
	r.t.Helper()
	s, err := New(r.deps)
	if err != nil {
		r.t.Fatal(err)
	}
	r.api = s
	r.srv = httptest.NewServer(s)
	r.t.Cleanup(r.srv.Close)
}

// resp is an answer, read.
type resp struct {
	status  int
	header  http.Header
	body    []byte
	request *http.Request
}

func (a resp) decode(t *testing.T, v any) {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(a.body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		t.Fatalf("%d %s: %v", a.status, a.body, err)
	}
}

func (a resp) errorBody(t *testing.T) apitypes.ErrorBody {
	t.Helper()
	var b apitypes.ErrorBody
	a.decode(t, &b)
	return b
}

// get reads with the bearer token.
func (r *rig) get(path string) resp {
	r.t.Helper()
	return r.send("GET", path, nil, nil)
}

// sign sends a signed write; headers may add Idempotency-Key and the like.
func (r *rig) sign(method, path string, body any, headers ...string) resp {
	r.t.Helper()
	var raw []byte
	switch b := body.(type) {
	case nil:
	case []byte:
		raw = b
	case string:
		raw = []byte(b)
	default:
		raw, _ = json.Marshal(body)
	}
	return r.signRaw(method, path, raw, headers...)
}

func (r *rig) signRaw(method, path string, raw []byte, headers ...string) resp {
	r.t.Helper()
	// Each call carries a nonce of its own: two identical requests of the same second are two signatures.
	now := time.Now()
	nonce := "rig-nonce-" + strconv.FormatInt(r.stamps.Add(1), 10)
	h := map[string]string{HeaderTimestamp: strconv.FormatInt(now.Unix(), 10), HeaderNonce: nonce, HeaderActor: "tester"}
	u, err := url.Parse(path)
	if err != nil {
		r.t.Fatal(err)
	}
	h[HeaderSignature] = Sign(testSecret, now.Unix(), nonce, method, u.RequestURI(), raw)
	for i := 0; i+1 < len(headers); i += 2 {
		h[headers[i]] = headers[i+1]
	}
	return r.send(method, path, raw, h)
}

func (r *rig) send(method, path string, body []byte, headers map[string]string) resp {
	r.t.Helper()
	req, err := http.NewRequest(method, r.srv.URL+path, bytes.NewReader(body))
	if err != nil {
		r.t.Fatal(err)
	}
	if method == "GET" {
		req.Header.Set("Authorization", "Bearer "+testToken)
	}
	for k, v := range headers {
		if v == "" {
			req.Header.Del(k)
		} else {
			req.Header.Set(k, v)
		}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return resp{status: res.StatusCode, header: res.Header, body: b, request: req}
}

// seedDeployments creates n deployments of the web service, oldest first, and returns their ids.
func (r *rig) seedDeployments(n int) []string {
	r.t.Helper()
	var ids []string
	for i := 0; i < n; i++ {
		id := store.NewID()
		// An offset that only grows across calls, so a later call is always newer than an earlier one, however fast the test runs.
		offset := time.Duration(r.stamps.Add(1)) * time.Millisecond
		err := r.st.CreateDeployment(context.Background(), store.Deployment{ID: id, Ref: webRef, Kind: "container", Version: "nginx:" + strconv.Itoa(i), Trigger: "api",
			CreatedAt: time.Now().UTC().Add(offset)})
		if err != nil {
			r.t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return ids
}
