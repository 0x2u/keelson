package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

var ctx = context.Background()

// t0 is a fixed instant, so that the tests that measure time do not depend on the clock.
var t0 = time.Date(2026, 10, 20, 10, 0, 0, 0, time.UTC)

var (
	web  = model.Ref{Project: "shop", Service: "web", Env: "production"}
	api  = model.Ref{Project: "shop", Service: "api", Env: "production"}
	webS = model.Ref{Project: "shop", Service: "web", Env: "staging"}
)

func open(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestRecordRequestRejectsReplaysUntilExpiry(t *testing.T) {
	s := open(t)
	now := time.Now()
	fresh, err := s.RecordRequest(ctx, "sig", now, now.Add(time.Minute))
	if err != nil || !fresh {
		t.Fatalf("first use must be fresh: %v, %v", fresh, err)
	}
	if fresh, _ := s.RecordRequest(ctx, "sig", now, now.Add(time.Minute)); fresh {
		t.Error("second use must be a replay")
	}
	if fresh, _ := s.RecordRequest(ctx, "other", now, now.Add(time.Minute)); !fresh {
		t.Error("a different signature is fresh")
	}
	later := now.Add(2 * time.Minute)
	if fresh, _ := s.RecordRequest(ctx, "sig", later, later.Add(time.Minute)); !fresh {
		t.Error("an expired signature is forgotten")
	}
}

func TestReopenKeepsData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	must(t, s.CreateDeployment(ctx, newDep("d", web, t0)))
	s.Close()

	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err := s.GetDeployment(ctx, "d"); err != nil {
		t.Errorf("data lost across reopen: %v", err)
	}
}

func TestANewDatabaseIsAtTheCurrentSchemaAndReadsBackWithoutBeingChanged(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if v, err := ReadSchemaVersion(path); err != nil || v != SchemaVersion() {
		t.Errorf("schema version %d, %v; want %d", v, err, SchemaVersion())
	}
}

func TestRefusesADatabaseFromANewerAgent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "future.db")
	db, _ := sql.Open("sqlite", "file:"+path)
	db.Exec("PRAGMA user_version = 99")
	db.Close()
	if s, err := Open(path); err == nil {
		s.Close()
		t.Error("a schema newer than the agent must be refused, not downgraded")
	}
}

func TestEveryTableOfIdentityCarriesTheThreeColumns(t *testing.T) {
	s := open(t)
	for _, table := range []string{"deployments", "service_state", "versions", "job_runs", "transitions", "stats", "server_events", "proofs", "restore_tests"} {
		rows, err := s.db.Query(`SELECT name FROM pragma_table_info('` + table + `')`)
		if err != nil {
			t.Fatal(err)
		}
		cols := map[string]bool{}
		for rows.Next() {
			var c string
			rows.Scan(&c)
			cols[c] = true
		}
		rows.Close()
		for _, want := range []string{"project", "service", "env"} {
			if !cols[want] {
				t.Errorf("%s has no %s column", table, want)
			}
		}
	}
}

func TestClaimEnrolmentIsAtomicAndSingleUse(t *testing.T) {
	s := open(t)
	now := time.Now()
	const n = 16
	wins := make(chan bool, n)
	for range n {
		go func() {
			fresh, err := s.ClaimEnrolment(ctx, "h1", now.Add(time.Minute), now)
			if err != nil {
				t.Error(err)
			}
			wins <- fresh
		}()
	}
	won := 0
	for range n {
		if <-wins {
			won++
		}
	}
	if won != 1 {
		t.Fatalf("%d concurrent claims of one code succeeded, want exactly 1", won)
	}
	if fresh, _ := s.ClaimEnrolment(ctx, "h1", now.Add(time.Minute), now.Add(time.Second)); fresh {
		t.Error("a used code was claimed again")
	}
	if fresh, _ := s.ClaimEnrolment(ctx, "h2", now.Add(time.Minute), now); !fresh {
		t.Error("another code must be claimable")
	}
	at, ok, err := s.EnrolmentUsed(ctx, "h1")
	if err != nil || !ok || !at.Equal(now.Truncate(time.Millisecond).UTC()) {
		t.Errorf("EnrolmentUsed = %v %v %v", at, ok, err)
	}
	if _, ok, _ := s.EnrolmentUsed(ctx, "nope"); ok {
		t.Error("an unknown code was reported used")
	}
}

func TestPruneEnrolmentsDropsOnlyExpiredRows(t *testing.T) {
	s := open(t)
	now := time.Now()
	s.ClaimEnrolment(ctx, "old", now.Add(-time.Second), now.Add(-time.Hour))
	s.ClaimEnrolment(ctx, "live", now.Add(time.Hour), now)
	must(t, s.PruneEnrolments(ctx, now))
	if _, ok, _ := s.EnrolmentUsed(ctx, "old"); ok {
		t.Error("an expired row was kept")
	}
	if _, ok, _ := s.EnrolmentUsed(ctx, "live"); !ok {
		t.Error("a live row was pruned")
	}
}

func TestStoresOnlyTheHashColumnsOfEnrolments(t *testing.T) {
	s := open(t)
	rows, err := s.db.Query(`SELECT name FROM pragma_table_info('enrolments') ORDER BY cid`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var c string
		rows.Scan(&c)
		cols = append(cols, c)
	}
	if strings.Join(cols, ",") != "hash,expires_at,used_at" {
		t.Errorf("enrolments columns = %v", cols)
	}
}

func TestServiceStateUpsertAndList(t *testing.T) {
	s := open(t)
	now := time.Now()
	if _, err := s.GetServiceState(ctx, web); !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	must(t, s.SetServiceState(ctx, ServiceState{Ref: web, Kind: "container", Container: "shop-web-1", HostPort: 40001, Version: "r:v1"}, now))
	must(t, s.SetServiceState(ctx, ServiceState{Ref: api, Kind: "container", Container: "shop-api-1", HostPort: 40002, Version: "r:a"}, now))
	must(t, s.SetServiceState(ctx, ServiceState{Ref: webS, Kind: "static", Version: "20261020-abc1234", Detail: []byte(`{"root":"x"}`)}, now))
	must(t, s.SetServiceState(ctx, ServiceState{Ref: model.Ref{Project: "blog", Service: "site", Env: "production"}, Kind: "static", Version: "v"}, now))
	must(t, s.SetServiceState(ctx, ServiceState{Ref: web, Kind: "container", Container: "shop-web-2", HostPort: 40003, Version: "r:v2"}, now.Add(time.Second)))

	got, err := s.GetServiceState(ctx, web)
	if err != nil || got.Container != "shop-web-2" || got.HostPort != 40003 || got.Version != "r:v2" || !got.UpdatedAt.Equal(now.Add(time.Second).Truncate(time.Millisecond)) {
		t.Errorf("upsert must replace the previous state: %+v, %v", got, err)
	}
	if st, _ := s.GetServiceState(ctx, webS); string(st.Detail) != `{"root":"x"}` || st.Kind != "static" {
		t.Errorf("the detail round-trips: %+v", st)
	}
	all, _ := s.ServiceStates(ctx, "")
	if len(all) != 4 || all[0].Project != "blog" || all[1].Service != "api" || all[2].Env != "production" || all[3].Env != "staging" {
		t.Errorf("one row per reference, ordered: %+v", all)
	}
	if shop, _ := s.ServiceStates(ctx, "shop"); len(shop) != 3 {
		t.Errorf("one project's states: %+v", shop)
	}
	if err := s.SetServiceState(ctx, ServiceState{Ref: model.Ref{Project: "Bad Name"}}, now); err == nil {
		t.Error("a state without a valid reference is refused")
	}
	if err := s.SetServiceState(ctx, ServiceState{Ref: web, Detail: []byte(`{`)}, now); err == nil {
		t.Error("a detail that is not JSON is refused")
	}
}

func TestDeleteServiceStateIsIdempotent(t *testing.T) {
	s := open(t)
	must(t, s.SetServiceState(ctx, ServiceState{Ref: web, Kind: "container", Version: "r"}, time.Now()))
	for range 2 {
		must(t, s.DeleteServiceState(ctx, web))
	}
	if _, err := s.GetServiceState(ctx, web); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
}

func TestAVersionBuiltOrReceivedHereIsLocalToItsReference(t *testing.T) {
	s := open(t)
	const v = "keelson-local/shop-web:0123456789abcdef0123456789abcdef01234567"
	if local, err := s.BuiltHere(ctx, web, v); err != nil || local {
		t.Fatalf("an unknown version is not local: %v %v", local, err)
	}
	must(t, s.RecordVersion(ctx, web, v, OriginBuilt, time.Now()))
	must(t, s.RecordVersion(ctx, web, v, OriginImported, time.Now())) // receiving it again is not an error
	if local, err := s.BuiltHere(ctx, web, v); err != nil || !local {
		t.Errorf("a version recorded here exists nowhere else: %v %v", local, err)
	}
	if local, _ := s.BuiltHere(ctx, api, v); local {
		t.Error("a version is recorded for one service, not for any")
	}
	if local, _ := s.BuiltHere(ctx, webS, v); local {
		t.Error("nor for every environment: a promotion records its own")
	}
	if local, _ := s.BuiltHere(ctx, web, v+"x"); local {
		t.Error("only that version")
	}
	if err := s.RecordVersion(ctx, web, v, "mystery", time.Now()); err == nil {
		t.Error("an unknown origin is refused")
	}
	var origin string
	s.db.QueryRow(`SELECT origin FROM versions`).Scan(&origin)
	if origin != OriginImported {
		t.Errorf("recording again refreshes the origin: %q", origin)
	}
}
