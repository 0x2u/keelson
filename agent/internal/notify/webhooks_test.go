package notify

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestASlackWebhookIsPostedTheMessage(t *testing.T) {
	var body map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		json.NewDecoder(r.Body).Decode(&body)
		io.WriteString(w, "ok")
	}))
	defer srv.Close()
	conns := fakeConns{"slack_webhook/alerts": {{}, {"url": srv.URL + "/services/T0/B0/SECRET\n"}}}
	h := newChannels(t, serverWith(t, conns, "slack_webhook/alerts"), conns)
	got, err := h.svc.Test(context.Background())
	if err != nil || len(got) != 1 || got[0] != (ChannelResult{Channel: "slack_webhook", Connection: "slack_webhook/alerts", OK: true}) {
		t.Fatalf("%+v %v", got, err)
	}
	if text, _ := body["text"].(string); !strings.Contains(text, "Test notification") {
		t.Errorf("%v", body)
	}
}

func TestASlackWebhookNeverShowsItsAddressAndIsNotFollowed(t *testing.T) {
	var followed atomic.Int32
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { followed.Add(1) }))
	defer elsewhere.Close()
	var status atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch s := int(status.Load()); s {
		case http.StatusTemporaryRedirect:
			http.Redirect(w, r, elsewhere.URL, s)
		case http.StatusNotFound:
			w.WriteHeader(s)
			io.WriteString(w, "no_service")
		default:
			w.WriteHeader(s)
			io.WriteString(w, "<html>"+r.URL.Path+"</html>")
		}
	}))
	s := NewSlackWebhook("slack_webhook/alerts", srv.URL+"/services/SECRETPATH")
	for code, want := range map[int]struct {
		says      string
		permanent bool
	}{404: {"404 (no_service)", true}, 410: {"410", true}, 429: {"429", false}, 503: {"503", false}, 307: {"307", false}} {
		status.Store(int32(code))
		err := s.Send(context.Background(), event("x"))
		if err == nil || !strings.Contains(err.Error(), want.says) || permanent(err) != want.permanent || strings.Contains(err.Error(), "SECRETPATH") {
			t.Errorf("%d: %v (permanent %v)", code, err, permanent(err))
		}
	}
	if followed.Load() != 0 {
		t.Error("the message followed a redirect")
	}
	srv.Close()
	if err := s.Send(context.Background(), event("x")); err == nil || strings.Contains(err.Error(), "SECRETPATH") || Reason(err) != "refused" {
		t.Errorf("%v", err)
	}
}

func TestOnlyWhatMayPassIsAskedAgain(t *testing.T) {
	for status, want := range map[int]int32{400: 1, 401: 1, 404: 1, 408: attempts, 429: attempts, 500: attempts, 502: attempts} {
		var calls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			calls.Add(1)
			w.WriteHeader(status)
		}))
		n := New(quiet)
		n.sleep = func(context.Context, time.Duration) error { return nil }
		for _, s := range []Sender{NewWebhook("webhook/x", srv.URL, ""), NewTelegram("telegram/x", srv.URL, "1:T", "1"), NewSlackWebhook("slack_webhook/x", srv.URL)} {
			calls.Store(0)
			if err := n.sendWithRetry(context.Background(), s, event("x")); err == nil || calls.Load() != want {
				t.Errorf("%s answering %d: %d calls, want %d (%v)", s.Name(), status, calls.Load(), want, err)
			}
		}
		srv.Close()
	}
}

func TestATelegramTopicIsWrittenToAndItsAnswerCannotLeakTheToken(t *testing.T) {
	var sent map[string]any
	refuse := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sent = nil
		json.NewDecoder(r.Body).Decode(&sent)
		if refuse {
			w.WriteHeader(404)
			io.WriteString(w, `{"ok":false,"description":"no route `+r.URL.Path+`"}`)
			return
		}
		io.WriteString(w, `{"ok":true}`)
	}))
	defer srv.Close()
	conns := fakeConns{
		"telegram/topic": {{"chat_id": "-100", "thread_id": "7", "api_url": srv.URL}, {"token": "1:SECRETTOKEN"}},
		"telegram/plain": {{"chat_id": "-100", "api_url": srv.URL}, {"token": "1:SECRETTOKEN"}},
	}
	p, err := buildPlan(serverWith(t, conns, "telegram/topic", "telegram/plain"), conns)
	if err != nil {
		t.Fatal(err)
	}
	if err := p.senders[0].Send(context.Background(), event("x")); err != nil || sent["message_thread_id"] != float64(7) {
		t.Errorf("%v %v", err, sent)
	}
	if err := p.senders[1].Send(context.Background(), event("x")); err != nil {
		t.Fatal(err)
	}
	if _, has := sent["message_thread_id"]; has {
		t.Errorf("a chat without topics is written to as before: %v", sent)
	}
	refuse = true
	if err := p.senders[0].Send(context.Background(), event("x")); err == nil || strings.Contains(err.Error(), "SECRETTOKEN") {
		t.Errorf("%v", err)
	}
}
