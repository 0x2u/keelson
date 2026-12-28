package traffic

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/sitecheck"
)

// visit is an access entry with its visitor.
func visit(at time.Time, host, uri, ip, ua string) string {
	agent, _ := json.Marshal(ua)
	return fmt.Sprintf(`{"ts":%d,"request":{"remote_ip":"172.18.0.1","client_ip":%q,"method":"GET","host":%q,"uri":%q,"headers":{"User-Agent":[%s]}},"duration":0.012,"size":10,"status":200}`+"\n",
		at.Unix(), ip, host, uri, agent)
}

func appendTo(t *testing.T, path, text string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(text); err != nil {
		t.Fatal(err)
	}
}

func pathsOf(visits []Visit) string {
	var out []string
	for _, v := range visits {
		out = append(out, v.Host+v.Path)
	}
	return strings.Join(out, " ")
}

func TestVisitsAreThoseOfTheServiceWithoutTheChecksNorTheQuery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "access.log")
	appendTo(t, path, visit(t0, "shop.example.com", "/one", "203.0.113.1", "Firefox")+
		visit(t0, "blog.example.com", "/other?from=shop.example.com", "203.0.113.2", "Firefox")+
		visit(t0, "shop.example.com", "/check", "203.0.113.3", sitecheck.UserAgent)+
		visit(t0, "a.preview.example.com", "/preview", "203.0.113.4", "Firefox")+
		visit(t0, "shop.example.com", "/two?token=secret", "203.0.113.5", "Fire\x1b[31mfox\u202e"))
	r := newRecorder(path, nil)
	v, err := r.Visits(ctx, web)
	if err != nil {
		t.Fatal(err)
	}
	got, err := v.Tail(10)
	if err != nil {
		t.Fatal(err)
	}
	if p := pathsOf(got); p != "shop.example.com/one shop.example.com/two" {
		t.Fatalf("got %q", p)
	}
	if got[1].IP != "203.0.113.5" || got[1].UserAgent != "Fire[31mfox" || got[1].DurationMs != 12 {
		t.Errorf("got %+v", got[1])
	}
	of, err := r.Visits(ctx, pr)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := of.Tail(10); pathsOf(got) != "a.preview.example.com/preview" {
		t.Errorf("the preview got %q", pathsOf(got))
	}
}

func TestVisitsLooksFurtherBackForAQuietService(t *testing.T) {
	path := filepath.Join(t.TempDir(), "access.log")
	noise := strings.Repeat(visit(t0, "blog.example.com", "/"+strings.Repeat("x", 500), "203.0.113.2", "Firefox"), 5000) // over firstWindow
	appendTo(t, path, visit(t0, "shop.example.com", "/old", "203.0.113.1", "Firefox")+noise+visit(t0, "shop.example.com", "/new", "203.0.113.1", "Firefox"))
	if len(noise) <= firstWindow {
		t.Fatal("the noise fits in the first window")
	}
	v, err := newRecorder(path, nil).Visits(ctx, web)
	if err != nil {
		t.Fatal(err)
	}
	for n, want := range map[int]string{0: "", 1: "shop.example.com/new", 5: "shop.example.com/old shop.example.com/new"} {
		if got, err := v.Tail(n); err != nil || pathsOf(got) != want {
			t.Errorf("the last %d: got %q, %v, want %q", n, pathsOf(got), err, want)
		}
	}
}

func TestVisitsFollowsFromTheTailOnAcrossARotation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "access.log")
	appendTo(t, path, visit(t0, "shop.example.com", "/before", "203.0.113.1", "Firefox"))
	v, err := newRecorder(path, nil).Visits(ctx, web)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := v.Tail(10); err != nil {
		t.Fatal(err)
	}
	appendTo(t, path, visit(t0, "shop.example.com", "/last", "203.0.113.1", "Firefox"))
	if err := os.Rename(path, path+".1"); err != nil {
		t.Fatal(err)
	}
	appendTo(t, path, visit(t0, "blog.example.com", "/other", "203.0.113.1", "Firefox")+visit(t0, "shop.example.com", "/first", "203.0.113.1", "Firefox"))

	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var got []Visit
	err = v.Follow(ctx, func(x Visit) error {
		if got = append(got, x); len(got) == 2 {
			cancel()
		}
		return nil
	})
	if err != nil || pathsOf(got) != "shop.example.com/last shop.example.com/first" {
		t.Errorf("got %q, %v", pathsOf(got), err)
	}
}

func TestVisitsSayWhyThereAreNone(t *testing.T) {
	if _, err := newRecorder("", nil).Visits(ctx, web); !errors.Is(err, ErrNoAccessLog) {
		t.Errorf("without an access log: %v", err)
	}
	if _, err := newRecorder("/x", nil).Visits(ctx, model.Ref{Project: "shop", Service: "worker", Env: "production"}); !errors.Is(err, ErrNoHost) {
		t.Errorf("without a domain: %v", err)
	}
	var why NoVisits
	if _, err := newRecorder(filepath.Join(t.TempDir(), "absent.log"), nil).Visits(ctx, web); !errors.As(err, &why) || !strings.Contains(err.Error(), "absent.log is not read: the file does not exist") {
		t.Errorf("without the file: %v", err)
	}
}
