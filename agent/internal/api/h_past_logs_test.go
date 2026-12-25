package api

import (
	"context"
	"net/url"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
)

func TestPastLogsAreListedAndSearched(t *testing.T) {
	past := pastlogs.New(filepath.Join(t.TempDir(), "logs"))
	at := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	err := past.Keep(context.Background(), webRef, pastlogs.Log{Container: "shop-web-1", Version: "web:v1", Deployment: "d1"}, func(_ context.Context, _ int, fn func(docker.LogLine) error) error {
		_ = fn(docker.LogLine{Time: at, Stream: "stdout", Line: "listening"})
		return fn(docker.LogLine{Time: at.Add(time.Second), Stream: "stderr", Line: "Payment refused"})
	})
	if err != nil {
		t.Fatal(err)
	}
	r := newRig(t, func(r *rig) { r.deps.PastLogs = past })
	base := "/v2/services/" + url.PathEscape(webRef.String()) + "/logs/past"

	var list apitypes.PastLogs
	r.get(base).decode(t, &list)
	if len(list.Items) != 1 {
		t.Fatalf("%+v", list)
	}
	l := list.Items[0]
	if l.Version != "web:v1" || l.DeploymentID != "d1" || l.Lines != 2 || l.From == nil || !l.From.Equal(at) {
		t.Errorf("%+v", l)
	}
	var got apitypes.PastLogLines
	r.get(base+"/"+l.ID+"?q=REFUSED").decode(t, &got)
	if got.Matched != 1 || len(got.Lines) != 1 || got.Lines[0].Line != "Payment refused" || got.Lines[0].Stream != apitypes.LogStderr || got.Log.ID != l.ID {
		t.Errorf("%+v", got)
	}
	// A service that was never replaced has an empty list, not null.
	if a := r.get("/v2/services/" + url.PathEscape("shop/db@production") + "/logs/past"); a.status != 200 || string(a.body) != `{"items":[]}`+"\n" && string(a.body) != `{"items":[]}` {
		t.Errorf("%d %s", a.status, a.body)
	}
	for path, want := range map[string]int{
		base + "/" + l.ID + "?limit=0":       400,
		base + "/" + l.ID + "?limit=5001":    400,
		base + "/" + l.ID + "?stream=stdin":  400,
		base + "/1":                          404,
		base + "/..%2Fproduction":            404,
		"/v2/services/shop%2Fnope/logs/past": 404,
	} {
		if a := r.get(path); a.status != want {
			t.Errorf("%s: %d, want %d", path, a.status, want)
		}
	}
	r.api.d.PastLogs = nil
	if a := r.get(base); a.status != 503 {
		t.Errorf("without a store: %d", a.status)
	}
}

func TestASearchReadsTheCurrentLogThenThePastOnesNewestFirst(t *testing.T) {
	past := pastlogs.New(filepath.Join(t.TempDir(), "logs"))
	day := func(d, s int) time.Time { return time.Date(2026, 12, d, 10, 0, s, 0, time.UTC) }
	keep := func(d int, lines ...string) {
		t.Helper()
		err := past.Keep(context.Background(), webRef, pastlogs.Log{Container: "shop-web-old"}, func(_ context.Context, _ int, fn func(docker.LogLine) error) error {
			for i, l := range lines {
				if err := fn(docker.LogLine{Time: day(d, i), Stream: "stdout", Line: l}); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	keep(10, "ERROR payment refused: oldest", "INFO fine")
	keep(12, "WARN payment slow", "ERROR payment refused: middle")
	r := newRig(t, func(r *rig) { r.deps.PastLogs = past })
	r.docker.logLines = []docker.LogLine{{Time: day(14, 0), Stream: "stderr", Line: `{"level":"error","msg":"Payment refused: now"}`}, {Time: day(14, 1), Stream: "stdout", Line: "GET /payment 200"}}
	search := func(query string) (got apitypes.LogSearch, texts []string) {
		t.Helper()
		r.get("/v2/services/"+url.PathEscape(webRef.String())+"/logs/search?"+query).decode(t, &got)
		for _, l := range got.Lines {
			texts = append(texts, l.Line)
		}
		return got, texts
	}
	now, middle, oldest := `{"level":"error","msg":"Payment refused: now"}`, "ERROR payment refused: middle", "ERROR payment refused: oldest"

	got, texts := search("q=payment+refused")
	if !slices.Equal(texts, []string{now, middle, oldest}) || got.More || got.Logs != 3 || got.Of != 3 {
		t.Errorf("%v %+v", texts, got)
	}
	if got.Lines[0].Log != "" || got.Lines[1].Log == "" || got.Lines[1].Log == got.Lines[2].Log || got.Lines[0].Level != apitypes.LogError {
		t.Errorf("sources and levels: %+v", got.Lines)
	}
	if _, texts = search("level=warn&q=payment"); !slices.Equal(texts, []string{now, middle, "WARN payment slow", oldest}) {
		t.Errorf("at least a warning: %v", texts)
	}
	// Enough lines: the older logs are not read, and the answer says there may be more.
	if got, texts = search("level=error&limit=2"); !slices.Equal(texts, []string{now, middle}) || !got.More || got.Logs != 2 {
		t.Errorf("limit: %v %+v", texts, got)
	}
	if got, texts = search("since=2026-12-12T00:00:00Z&until=2026-12-13T00:00:00Z"); !slices.Equal(texts, []string{middle, "WARN payment slow"}) || got.More {
		t.Errorf("period: %v %+v", texts, got)
	}
	if _, texts = search("stream=stderr"); !slices.Equal(texts, []string{now}) {
		t.Errorf("stream: %v", texts)
	}
	if got, _ = search("q=nothing-like-it"); got.Lines == nil || len(got.Lines) != 0 || got.More {
		t.Errorf("nothing: %+v", got)
	}
	for _, bad := range []string{"level=loud", "limit=0", "limit=2001", "since=yesterday", "stream=stdin"} {
		if a := r.get("/v2/services/" + url.PathEscape(webRef.String()) + "/logs/search?" + bad); a.status != 400 {
			t.Errorf("%s: %d", bad, a.status)
		}
	}
}
