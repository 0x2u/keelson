package store

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

var backup = model.Ref{Project: "shop", Service: "backup", Env: "production"}

func TestJobRunsLifecycleOutputCapAndPruning(t *testing.T) {
	s := open(t)
	base := time.Now().Truncate(time.Millisecond)
	mk := func(id string, offset time.Duration) {
		t.Helper()
		must(t, s.CreateJobRun(ctx, JobRun{ID: id, Ref: backup, Trigger: "schedule", Status: JobRunning, StartedAt: base.Add(offset)}))
	}
	mk("a", 0)
	run, err := s.GetJobRun(ctx, "a")
	if err != nil || run.Status != JobRunning || run.FinishedAt != nil || run.Ref != backup {
		t.Fatalf("a new run is running: %+v, %v", run, err)
	}
	if running, _ := s.RunningJobRuns(ctx); len(running) != 1 {
		t.Errorf("RunningJobRuns: %v", running)
	}

	long := strings.Repeat("x", maxJobOutput) + "END"
	must(t, s.FinishJobRun(ctx, "a", JobFailed, "HTTP 500", long, base.Add(time.Second)))
	run, _ = s.GetJobRun(ctx, "a")
	if run.Status != JobFailed || run.Detail != "HTTP 500" || run.FinishedAt == nil || !strings.HasSuffix(run.Output, "END") || len(run.Output) > maxJobOutput+4 {
		t.Errorf("the output must keep its tail within the cap: %d bytes, %+v", len(run.Output), run.Status)
	}
	if running, _ := s.RunningJobRuns(ctx); len(running) != 0 {
		t.Error("a finished run is not running")
	}

	mk("b", time.Minute)
	mk("c", 2*time.Minute)
	other := model.Ref{Project: "shop", Service: "report", Env: "production"}
	must(t, s.CreateJobRun(ctx, JobRun{ID: "other", Ref: other, Trigger: "manual", Status: JobRunning, StartedAt: base}))
	page, _ := s.JobRuns(ctx, backup, "", 10)
	if len(page.Items) != 3 || page.Items[0].ID != "c" || page.Items[2].ID != "a" || page.Next != "" {
		t.Errorf("newest first, one job only: %+v", page)
	}

	must(t, s.PruneJobRuns(ctx, backup, 2))
	page, _ = s.JobRuns(ctx, backup, "", 10)
	if len(page.Items) != 2 || page.Items[1].ID != "b" {
		t.Errorf("pruning keeps the newest: %+v", page.Items)
	}
	if o, _ := s.JobRuns(ctx, other, "", 10); len(o.Items) != 1 {
		t.Error("pruning one job must not touch another")
	}
	if _, err := s.GetJobRun(ctx, "nope"); !errors.Is(err, ErrNotFound) {
		t.Errorf("want ErrNotFound, got %v", err)
	}
}

func TestJobRunsPageThroughRunsStartedTogether(t *testing.T) {
	s := open(t)
	for i := range 7 {
		must(t, s.CreateJobRun(ctx, JobRun{ID: fmt.Sprintf("r%d", i), Ref: backup, Trigger: "schedule", Status: JobSucceeded, StartedAt: t0}))
	}
	var got []string
	cursor := ""
	for range 10 {
		page, err := s.JobRuns(ctx, backup, cursor, 3)
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range page.Items {
			got = append(got, r.ID)
		}
		if cursor = page.Next; cursor == "" {
			break
		}
	}
	if want := []string{"r6", "r5", "r4", "r3", "r2", "r1", "r0"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	if _, err := s.JobRuns(ctx, backup, "garbage", 3); !errors.Is(err, ErrBadCursor) {
		t.Errorf("%v", err)
	}
}
