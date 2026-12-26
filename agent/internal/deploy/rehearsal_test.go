package deploy

import (
	"errors"
	"slices"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/secrets"
	"github.com/0x2u/keelson/agent/internal/store"
)

// rehearsalProject migrates its database after a backup, and warms a cache, which is not rehearsed.
const rehearsalProject = `schema: 2
project: shop
secrets: [DIRECT_URL]
services:
  db: {kind: database, engine: postgres, managed: true, backups: {schedule: "0 3 * * *"}}
  web:
    kind: container
    image: ghcr.io/x/web
    env: {OTHER: "postgresql://u:p@elsewhere:5432/shop-db"}
    uses: [{database: db, env: DATABASE_URL}, {database: db, env: {host: DB_HOST, user: DB_USER, password: DB_PASSWORD, database: DB_NAME, dsn: DB_DSN}}, {database: db, env: ASYNC_URL, scheme: postgresql+asyncpg}]
    secrets: [DIRECT_URL]
    before_activate:
      - {name: backup, backup: db}
      - {name: migrate, rehearse: true, secrets: [DIRECT_URL], run: {command: [migrate], env: {SHADOW: "postgresql://keelson-postgres:5432/shop-db"}}}
      - {name: warm, run: {command: [warm]}}
    run: {strategy: replace, health: {none: true, stable_after: 0s, timeout: 5s, interval: 1ms}}
`

const liveURL = "postgresql://u:p@keelson-postgres:5432/shop-db"

func newRehearsalRig(t *testing.T) (*rig, *fakeDatabases) {
	r := newRig(t, rehearsalProject)
	dbs := &fakeDatabases{}
	r.e.o.Databases = dbs
	if err := r.e.o.Secrets.Set(secrets.ProjectScope("shop"), []string{"DIRECT_URL"}, map[string]string{"DIRECT_URL": liveURL + "?schema=public"}); err != nil {
		t.Fatal(err)
	}
	return r, dbs
}

// ran names the steps that ran, each with the database it was given.
func (r *rig) ran() []string {
	var out []string
	for _, q := range r.sr.reqs {
		out = append(out, q.Step.Name+" "+q.Env["DATABASE_URL"][strings.LastIndex(q.Env["DATABASE_URL"], "/")+1:])
	}
	return out
}

func TestAMigrationIsTriedOnACopyFirst(t *testing.T) {
	r, dbs := newRehearsalRig(t)
	d := r.deploy(webRef, Request{Tag: "1"})
	wantStatus(t, d, store.StatusSucceeded)
	if got, want := r.ran(), []string{"migrate copy", "backup shop-db", "migrate shop-db", "warm shop-db"}; !slices.Equal(got, want) {
		t.Fatalf("ran %q, want %q", got, want)
	}
	tried, real := r.sr.reqs[0], r.sr.reqs[2]
	if got := tried.Env["DIRECT_URL"]; got != "postgresql://u:p@keelson-postgres:5432/copy?schema=public" {
		t.Errorf("a secret leads the rehearsal to the live database: %s", got)
	}
	if got := tried.Step.Run.Env["SHADOW"]; got != "postgresql://keelson-postgres:5432/copy" {
		t.Errorf("a variable of the step does too: %s", got)
	}
	if tried.Env["DB_NAME"] != "copy" || real.Env["DB_NAME"] != "shop-db" || tried.Env["DB_HOST"] != "keelson-postgres" || tried.Env["DB_USER"] != "u" || tried.Env["DB_PASSWORD"] != "p" {
		t.Errorf("the parts of the address: %v, then %v", tried.Env, real.Env)
	}
	if tried.Env["ASYNC_URL"] != "postgresql+asyncpg://u:p@keelson-postgres:5432/copy" || !strings.Contains(tried.Env["DB_DSN"], "dbname='copy'") || !strings.Contains(real.Env["DB_DSN"], "dbname='shop-db'") {
		t.Errorf("the other forms of the address: %v, then %v", tried.Env, real.Env)
	}
	if got := tried.Env["OTHER"]; got != "postgresql://u:p@elsewhere:5432/shop-db" {
		t.Errorf("the address of another server was changed: %s", got)
	}
	if real.Env["DIRECT_URL"] != liveURL+"?schema=public" || !strings.HasSuffix(real.Step.Run.Env["SHADOW"], "/shop-db") {
		t.Errorf("the real run is on the copy: %v %v", real.Env, real.Step.Run.Env)
	}
	if len(dbs.copies) != 1 || dbs.dropped != 1 {
		t.Errorf("copies %v, dropped %d", dbs.copies, dbs.dropped)
	}
	if !hasEvent(r.events(d.ID), "the rehearsal passed on a copy of the database") {
		t.Errorf("the log does not say it: %q", r.events(d.ID))
	}
}

func TestAMigrationThatFailsOnTheCopyNeverReachesTheDatabase(t *testing.T) {
	r, dbs := newRehearsalRig(t)
	wantStatus(t, r.deploy(webRef, Request{Tag: "1"}), store.StatusSucceeded)
	r.sr.reqs = nil
	r.sr.fail["migrate"] = errors.New("exit code 1")
	d := r.deploy(webRef, Request{Tag: "2"})
	wantStatus(t, d, store.StatusFailed)
	if got := r.ran(); !slices.Equal(got, []string{"migrate copy"}) {
		t.Errorf("ran %q", got)
	}
	if !strings.Contains(d.Error, "the database itself was not touched") {
		t.Errorf("the error does not say that nothing happened: %s", d.Error)
	}
	if dbs.dropped != 2 {
		t.Errorf("the copy is left behind: %d dropped", dbs.dropped)
	}
	if st, err := r.e.StatusOf(t.Context(), webRef); err != nil || st.Version != "ghcr.io/x/web:1" {
		t.Errorf("the previous version no longer serves: %+v %v", st, err)
	}
}

func TestARehearsalWithNoRoomOrNoCopy(t *testing.T) {
	r, dbs := newRehearsalRig(t)
	dbs.full = true
	d := r.deploy(webRef, Request{Tag: "1"})
	wantStatus(t, d, store.StatusSucceeded)
	if got := r.ran(); !slices.Equal(got, []string{"backup shop-db", "migrate shop-db", "warm shop-db"}) {
		t.Errorf("ran %q", got)
	}
	if !hasEvent(r.events(d.ID), "without a rehearsal") {
		t.Error("the log hides that nothing was rehearsed")
	}

	r.sr.reqs, dbs.full, dbs.copyErr = nil, false, errors.New("dump: permission denied")
	d = r.deploy(webRef, Request{Tag: "2"})
	wantStatus(t, d, store.StatusFailed)
	if len(r.sr.reqs) != 0 || !strings.Contains(d.Error, "permission denied") {
		t.Errorf("ran %q after %s", r.ran(), d.Error)
	}
}

func TestARollbackRehearsesNothing(t *testing.T) {
	p := strings.Replace(rehearsalProject, "rehearse: true,", "rehearse: true, on_rollback: true,", 1)
	r := newRig(t, p)
	dbs := &fakeDatabases{}
	r.e.o.Databases = dbs
	wantStatus(t, r.deploy(webRef, Request{Tag: "1"}), store.StatusSucceeded)
	wantStatus(t, r.deploy(webRef, Request{Tag: "2"}), store.StatusSucceeded)
	dbs.copies, r.sr.reqs = nil, nil
	id, _, err := r.e.Rollback(t.Context(), webRef, "me")
	if err != nil {
		t.Fatal(err)
	}
	wantStatus(t, r.await(id), store.StatusSucceeded)
	if len(dbs.copies) != 0 || !slices.Equal(r.ran(), []string{"migrate shop-db"}) {
		t.Errorf("copied %v, ran %q", dbs.copies, r.ran())
	}
}

func TestOnlyACommandBeforeTheActivationIsRehearsed(t *testing.T) {
	for _, bad := range []string{
		"before_activate: [{name: b, backup: db, rehearse: true}]",
		"after_activate: [{name: m, run: {command: [x]}, rehearse: true}]",
	} {
		doc := "schema: 2\nproject: shop\nservices:\n  db: {kind: database, engine: postgres, managed: true, backups: {schedule: \"0 3 * * *\"}}\n  web:\n    kind: container\n    image: ghcr.io/x/web\n    " + bad + "\n"
		if ps, is := model.ParseProjects([]byte(doc), "p.yaml"); ps != nil {
			t.Errorf("%s: accepted (%v)", bad, is)
		}
	}
}
