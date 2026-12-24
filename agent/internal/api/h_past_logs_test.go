package api

import (
	"context"
	"net/url"
	"path/filepath"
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
