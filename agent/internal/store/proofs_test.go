package store

import (
	"encoding/json"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func i64(n int64) *int64 { return &n }

func TestOnlyTheLatestProofOfAKindAndDatabaseIsKept(t *testing.T) {
	s := open(t)
	t0 := time.Now().Truncate(time.Millisecond)
	blog := model.Ref{Project: "blog", Service: "db", Env: "production"}
	for _, p := range []struct {
		kind string
		ref  model.Ref
		at   time.Time
	}{
		{ProofKey, web, t0},
		{ProofKey, web, t0.Add(time.Hour)},
		{ProofKey, web, t0.Add(-time.Hour)}, // an older proof never replaces a newer one
		{ProofKey, blog, t0},
		{ProofKey, webS, t0.Add(30 * time.Minute)}, // the same service in another environment is another database
		{ProofRestore, web, t0.Add(2 * time.Hour)},
		{ProofAlert, model.Ref{}, t0.Add(3 * time.Hour)},
	} {
		must(t, s.RecordProof(ctx, p.kind, p.ref, p.at))
	}
	got, err := s.Proofs(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for _, p := range got {
		lines = append(lines, p.Kind+"/"+p.Ref.String()+"@"+p.At.Sub(t0).String())
	}
	want := []string{"alert//@@3h0m0s", "key/blog/db@production@0s", "key/shop/web@production@1h0m0s", "key/shop/web@staging@30m0s", "restore/shop/web@production@2h0m0s"}
	if !slices.Equal(lines, want) {
		t.Errorf("\n got  %v\n want %v", lines, want)
	}
	var shape struct {
		Kind, Project, Service, Env string
		At                          string
	}
	raw, _ := json.Marshal(got[0])
	if err := json.Unmarshal(raw, &shape); err != nil || shape.Kind != "alert" || shape.Project != "" || !strings.HasSuffix(shape.At, "Z") || !strings.Contains(string(raw), `"at":"`) {
		t.Errorf("shape: %s", raw)
	}
	raw, _ = json.Marshal(got[1])
	if !strings.Contains(string(raw), `"project":"blog","service":"db","env":"production"`) {
		t.Errorf("a proof names its database with the three fields: %s", raw)
	}
}

func TestProofsOfAFreshStoreIsAnEmptyListNotNull(t *testing.T) {
	got, err := open(t).Proofs(ctx)
	if err != nil || got == nil || len(got) != 0 {
		t.Fatalf("%v %v", got, err)
	}
	if raw, _ := json.Marshal(got); string(raw) != "[]" {
		t.Errorf("%s", raw)
	}
}

func TestProofsSurviveARestartOfTheAgent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "a.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Now().Truncate(time.Millisecond)
	s.RecordProof(ctx, ProofRestore, web, at)
	s.Close()

	s, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	got, _ := s.Proofs(ctx)
	if len(got) != 1 || got[0].Kind != ProofRestore || got[0].Ref != web || !got[0].At.Equal(at) {
		t.Errorf("%+v", got)
	}
}

func TestARestoreTestRoundTripsAndKeepsItsScratchNameOutOfTheJSON(t *testing.T) {
	s := open(t)
	t0 := time.Now().Truncate(time.Millisecond)
	test := RestoreTest{ID: "t1", Ref: web, Backup: "shop/shop-20261020T030000Z.dump.age", BackupTime: t0.Add(-time.Hour), Scratch: "shop_rt_0badc0de", StartedAt: t0}
	if err := s.CreateRestoreTest(ctx, test); err != nil {
		t.Fatal(err)
	}
	got, err := s.RestoreTests(ctx, web, 10)
	if err != nil || len(got) != 1 || got[0].Status != TestRunning || got[0].FinishedAt != nil || got[0].Tables == nil {
		t.Fatalf("%+v %v", got, err)
	}
	raw, _ := json.Marshal(got[0])
	if strings.Contains(string(raw), "scratch") || strings.Contains(string(raw), "shop_rt_") || strings.Contains(string(raw), "finished_at") || strings.Contains(string(raw), `"error"`) || !strings.Contains(string(raw), `"tables":[]`) {
		t.Errorf("a running test: %s", raw)
	}
	if left, _ := s.Scratches(ctx); len(left) != 1 || left[0].Scratch != "shop_rt_0badc0de" || left[0].Ref != web {
		t.Errorf("%+v", left)
	}

	tables := []TableCount{{Name: "public.a", BackupRows: i64(3), LiveRows: nil}, {Name: "public.b", BackupRows: nil, LiveRows: i64(0)}}
	if err := s.FinishRestoreTest(ctx, "t1", TestPassed, "", tables, t0.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	s.ClearScratch(ctx, "t1")
	got, _ = s.RestoreTests(ctx, web, 10)
	raw, _ = json.Marshal(got[0])
	want := `"status":"passed"`
	if !strings.Contains(string(raw), want) || !strings.Contains(string(raw), `"tables":[{"name":"public.a","backup_rows":3,"live_rows":null},{"name":"public.b","backup_rows":null,"live_rows":0}]`) || !strings.Contains(string(raw), `"finished_at"`) {
		t.Errorf("shape: %s", raw)
	}
	if left, _ := s.Scratches(ctx); len(left) != 0 {
		t.Errorf("%+v", left)
	}
	if other, _ := s.RestoreTests(ctx, webS, 10); other == nil || len(other) != 0 {
		t.Errorf("another database has none, as []: %v", other)
	}
}

func TestAbandoningRestoreTestsFailsOnlyTheRunningOnes(t *testing.T) {
	s := open(t)
	now := time.Now()
	for _, id := range []string{"a", "b"} {
		s.CreateRestoreTest(ctx, RestoreTest{ID: id, Ref: web, Backup: "k", BackupTime: now, StartedAt: now})
	}
	s.FinishRestoreTest(ctx, "a", TestPassed, "", nil, now)
	if err := s.AbandonRestoreTests(ctx, "interrupted", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	got, _ := s.RestoreTests(ctx, web, 10)
	status := map[string]string{}
	for _, x := range got {
		status[x.ID] = x.Status + ":" + x.Error
		if x.FinishedAt == nil {
			t.Errorf("%s has no end", x.ID)
		}
	}
	if status["a"] != "passed:" || status["b"] != "failed:interrupted" {
		t.Errorf("%v", status)
	}
}
