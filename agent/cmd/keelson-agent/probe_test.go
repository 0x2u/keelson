package main

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

func TestProbeConnectionSendsTheTestMessage(t *testing.T) {
	var path, sent string
	tg := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		body, _ := io.ReadAll(r.Body)
		sent = string(body)
		if strings.Contains(r.URL.Path, "/botgood/") {
			w.Write([]byte(`{"ok":true}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
		w.Write([]byte(`{"ok":false}`))
	}))
	defer tg.Close()

	r := newRig(t, "schema: 2\nkind: server\nconnections:\n  telegram/ops: {type: telegram, chat_id: '1', api_url: "+tg.URL+"}\n  telegram/lost: {type: telegram, chat_id: '1', api_url: "+tg.URL+"}\n  webhook/pager: {type: webhook, url: https://example.com}\n  smtp/app: {type: smtp, host: smtp.example.com}\n", nil)
	probe := probeConnection(r.conns, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))

	if err := r.sec.PutConnection("telegram/ops", map[string]string{"token": "good"}); err != nil {
		t.Fatal(err)
	}
	if got := probe(t.Context(), "telegram/ops"); !got.OK || path != "/botgood/sendMessage" || !strings.Contains(sent, "Test notification") {
		t.Errorf("a token the service accepts: %+v (asked %s with %s)", got, path, sent)
	}
	if err := r.sec.PutConnection("smtp/app", map[string]string{"password": "p"}); err != nil {
		t.Fatal(err)
	}
	if got := probe(t.Context(), "smtp/app"); got.OK || got.Reason != apitypes.ProbeUnsupported {
		t.Errorf("an smtp connection with nobody to write to has no test: %+v", got)
	}
	if err := r.sec.PutConnection("telegram/ops", map[string]string{"token": "bad"}); err != nil {
		t.Fatal(err)
	}
	if got := probe(t.Context(), "telegram/ops"); got.OK || got.Reason != apitypes.ProbeRejected {
		t.Errorf("a token it refuses: %+v", got)
	}
	if got := probe(t.Context(), "telegram/lost"); got.OK || got.Reason != apitypes.ProbeRejected {
		t.Errorf("a connection with no token is not accepted: %+v", got)
	}
	if got := probe(t.Context(), "webhook/pager"); got.OK || got.Reason != apitypes.ProbeUnsupported {
		t.Errorf("a type with no probe says so: %+v", got)
	}

	tg.Close()
	got := probe(t.Context(), "telegram/ops")
	if got.OK || got.Reason != apitypes.ProbeRefused {
		t.Errorf("nothing listens: %+v", got)
	}
}
