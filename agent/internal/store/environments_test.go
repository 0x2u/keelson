package store

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

func mkEnv(name string, key string, version string, exp time.Duration) Environment {
	return Environment{Project: "shop", Name: name, Template: "preview", Key: key, Domain: name + ".example.com", Version: version, DeploymentID: "d-" + version, ExpiresAt: t0.Add(exp)}
}

func TestEnvironmentsRoundTripAndKeepTheirCreationTime(t *testing.T) {
	s := open(t)
	created, err := s.UpsertEnvironment(ctx, mkEnv("pr-2", "2", "r:a", time.Hour), t0)
	if err != nil || !created {
		t.Fatalf("created=%v err=%v", created, err)
	}
	_, err = s.UpsertEnvironment(ctx, mkEnv("pr-1", "1", "r:b", time.Hour), t0.Add(time.Minute))
	must(t, err)

	created, err = s.UpsertEnvironment(ctx, mkEnv("pr-2", "2", "r:c", 2*time.Hour), t0.Add(2*time.Minute))
	if err != nil || created {
		t.Fatalf("a second upsert updates: created=%v err=%v", created, err)
	}
	e, err := s.GetEnvironment(ctx, "shop", "pr-2")
	if err != nil || e.Version != "r:c" || e.DeploymentID != "d-r:c" || !e.CreatedAt.Equal(t0) || !e.UpdatedAt.Equal(t0.Add(2*time.Minute)) || !e.ExpiresAt.Equal(t0.Add(2*time.Hour)) {
		t.Fatalf("%+v %v", e, err)
	}
	byKey, err := s.EnvironmentByKey(ctx, "shop", "preview", "2")
	if err != nil || byKey.Name != "pr-2" {
		t.Errorf("found by its key: %+v %v", byKey, err)
	}
	if _, err := s.EnvironmentByKey(ctx, "shop", "preview", "3"); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
	if _, err := s.EnvironmentByKey(ctx, "other", "preview", "2"); !errors.Is(err, ErrNotFound) {
		t.Errorf("the key is a project's: %v", err)
	}

	all, err := s.Environments(ctx, "")
	if err != nil || len(all) != 2 || all[0].Name != "pr-2" || all[1].Name != "pr-1" {
		t.Fatalf("listed oldest first by creation: %+v %v", all, err)
	}
	if none, _ := s.Environments(ctx, "blog"); len(none) != 0 {
		t.Errorf("%+v", none)
	}

	// (project, template, key) is unique: another name for the same pull request is refused.
	if _, err := s.UpsertEnvironment(ctx, mkEnv("other", "2", "r:z", time.Hour), t0); err == nil {
		t.Error("two instances of one pull request must be refused")
	}
	// The same key in another project is another pull request.
	other := mkEnv("pr-2", "2", "r:q", time.Hour)
	other.Project = "blog"
	if _, err := s.UpsertEnvironment(ctx, other, t0); err != nil {
		t.Errorf("%v", err)
	}
	if _, err := s.UpsertEnvironment(ctx, Environment{Project: "shop", Name: "x"}, t0); err == nil {
		t.Error("an environment needs its template and key")
	}

	must(t, s.DeleteEnvironment(ctx, "shop", "pr-2"))
	must(t, s.DeleteEnvironment(ctx, "shop", "pr-2")) // deleting twice is fine
	if _, err := s.GetEnvironment(ctx, "shop", "pr-2"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
}

func TestEnvironmentsExpireAndCountPerTemplate(t *testing.T) {
	s := open(t)
	for i, exp := range []time.Duration{time.Hour, 3 * time.Hour, 2 * time.Hour} {
		name := []string{"pr-1", "pr-2", "pr-3"}[i]
		_, err := s.UpsertEnvironment(ctx, mkEnv(name, name[3:], "r:"+name, exp), t0)
		must(t, err)
	}
	nightly := mkEnv("nightly-1", "1", "r:n", time.Hour)
	nightly.Template = "nightly"
	_, err := s.UpsertEnvironment(ctx, nightly, t0)
	must(t, err)

	exp, err := s.ExpiredEnvironments(ctx, t0.Add(2*time.Hour))
	var names []string
	for _, e := range exp {
		names = append(names, e.Name)
	}
	if err != nil || !slices.Equal(names, []string{"nightly-1", "pr-1", "pr-3"}) {
		t.Errorf("expired at the cutoff, soonest first: %v %v", names, err)
	}
	if n, err := s.CountEnvironments(ctx, "shop", "preview"); err != nil || n != 3 {
		t.Errorf("a template's own count: %d %v", n, err)
	}
	if n, _ := s.CountEnvironments(ctx, "shop", "nightly"); n != 1 {
		t.Errorf("%d", n)
	}
}

func TestEvictionRemovesFailedInstancesFirstThenTheLeastRecentlyDeployed(t *testing.T) {
	s := open(t)
	at := func(m int) time.Time { return t0.Add(time.Duration(m) * time.Minute) }
	// Four instances: updated at 1, 2, 3 and 4 minutes. pr-2 failed, pr-4 failed too, pr-1 serves, pr-3 is still deploying;
	// pr-5 was just written, its deployment not yet recorded.
	for i, status := range []string{StatusSucceeded, StatusFailed, StatusRunning, StatusRolledBack} {
		id := "d" + string(rune('1'+i))
		e := mkEnv("pr-"+string(rune('1'+i)), string(rune('1'+i)), "r", time.Hour)
		e.DeploymentID = id
		_, err := s.UpsertEnvironment(ctx, e, at(i+1))
		must(t, err)
		ran(t, s, newDep(id, model.Ref{Project: "shop", Service: "web", Env: e.Name}, at(i)), status)
	}
	e5 := mkEnv("pr-5", "5", "r", time.Hour)
	e5.DeploymentID = "not-yet-written"
	_, err := s.UpsertEnvironment(ctx, e5, at(5))
	must(t, err)

	order := func(except string) []string {
		t.Helper()
		list, err := s.EvictionOrder(ctx, "shop", "preview", except)
		if err != nil {
			t.Fatal(err)
		}
		var names []string
		for _, e := range list {
			names = append(names, e.Name)
		}
		return names
	}
	if got, want := order(""), []string{"pr-2", "pr-4", "pr-1", "pr-3", "pr-5"}; !slices.Equal(got, want) {
		t.Errorf("failed first, then least recently updated: %v, want %v", got, want)
	}
	if got := order("pr-2"); slices.Contains(got, "pr-2") || len(got) != 4 {
		t.Errorf("the instance room is made for is never a victim: %v", got)
	}
}
