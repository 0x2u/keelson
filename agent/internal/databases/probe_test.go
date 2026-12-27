package databases

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// probeService is a service whose connection s3/b is a bucket at address, with what it logs.
func probeService(t *testing.T, address string) (*Service, *bytes.Buffer) {
	t.Helper()
	conns := &fakeConns{conns: map[string]fakeConn{"s3/b": {
		plain:  map[string]string{"endpoint": address, "region": "auto", "bucket": "my-backups", "prefix": "srv", "access_key_id": "AKIA"},
		secret: map[string]string{"secret_access_key": "TOP-SECRET"},
	}}}
	logs := &bytes.Buffer{}
	return New(Options{Connections: conns, DataDir: t.TempDir(), Log: slog.New(slog.NewTextHandler(logs, nil))}), logs
}

func TestATestOfABucketWritesReadsListsAndLeavesNothing(t *testing.T) {
	f := &fakeS3{objects: map[string][]byte{"my-backups/srv/shop-db/old.age": []byte("x")}}
	srv := httptest.NewServer(f)
	defer srv.Close()
	svc, _ := probeService(t, srv.URL)
	if got := svc.TestDestination(t.Context(), "s3/b"); !got.OK || got.Reason != "" {
		t.Fatalf("%+v", got)
	}
	if f.puts != 1 || len(f.objects) != 1 || f.objects["my-backups/srv/shop-db/old.age"] == nil {
		t.Errorf("%d uploads, objects left: %v", f.puts, f.objects)
	}
	for _, r := range f.requests {
		if strings.Contains(r, "old.age") {
			t.Errorf("a backup is not touched: %s", r)
		}
	}
}

func TestATestOfABucketSaysWhatIsWrong(t *testing.T) {
	answer := func(status int, only string) string {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if only == "" || r.Method == only {
				w.WriteHeader(status)
				io.WriteString(w, "<Error><Code>Nope</Code><Message>no</Message></Error>")
				return
			}
			w.WriteHeader(http.StatusOK)
		}))
		t.Cleanup(srv.Close)
		return srv.URL
	}
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	for name, c := range map[string]struct {
		address string
		want    apitypes.ProbeFailure
	}{
		"a key it does not know":    {answer(403, ""), apitypes.ProbeRejected},
		"a key of the wrong form":   {answer(400, ""), apitypes.ProbeRejected},
		"a bucket that is not":      {answer(404, ""), apitypes.ProbeMissing},
		"a key that may only read":  {answer(403, "PUT"), apitypes.ProbeRejected},
		"nothing at the address":    {closed.URL, apitypes.ProbeRefused},
		"another region":            {answer(301, ""), apitypes.ProbeOther},
		"an address that is not ok": {"http://s3.example.com", apitypes.ProbeOther},
	} {
		t.Run(name, func(t *testing.T) {
			svc, logs := probeService(t, c.address)
			if got := svc.TestDestination(t.Context(), "s3/b"); got.OK || got.Reason != c.want {
				t.Errorf("%+v, want %s", got, c.want)
			}
			if !strings.Contains(logs.String(), "s3/b") || strings.Contains(logs.String(), "TOP-SECRET") {
				t.Errorf("the log says why, without the secret: %s", logs)
			}
		})
	}
}

func TestAKeyThatCannotDeleteFailsTheTest(t *testing.T) {
	f := &fakeS3{objects: map[string][]byte{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		f.ServeHTTP(w, r)
	}))
	defer srv.Close()
	svc, _ := probeService(t, srv.URL)
	if got := svc.TestDestination(t.Context(), "s3/b"); got.OK || got.Reason != apitypes.ProbeRejected {
		t.Fatalf("old backups could never be deleted: %+v", got)
	}
}
