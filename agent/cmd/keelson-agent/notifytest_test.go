package main

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNotifyTestSendsOnEveryChannelAndSaysWhichFailed(t *testing.T) {
	var hits int
	hook := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		io.Copy(io.Discard, r.Body)
	}))
	defer hook.Close()
	broken := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusInternalServerError) }))
	defer broken.Close()

	server := testServerFile + "connections:\n  webhook/good: {type: webhook, url: " + hook.URL + "}\n  webhook/bad: {type: webhook, url: " + broken.URL + "}\nnotifications:\n  channels: [webhook/good, webhook/bad]\n"
	cfg := configDir(t, server, nil)
	var out bytes.Buffer
	err := runNotifyTest(context.Background(), &out, cfg, t.TempDir())
	if err == nil || !strings.Contains(err.Error(), "1 channel(s) failed") {
		t.Fatalf("one channel fails: %v\n%s", err, out.String())
	}
	if !strings.Contains(out.String(), "ok    webhook/good") || !strings.Contains(out.String(), "FAIL  webhook/bad") || hits != 1 {
		t.Errorf("hits %d:\n%s", hits, out.String())
	}
}

func TestNotifyTestRefusesWhenThereIsNothingToTest(t *testing.T) {
	var out bytes.Buffer
	if err := runNotifyTest(context.Background(), &out, configDir(t, testServerFile, nil), t.TempDir()); err == nil || !strings.Contains(err.Error(), "no notification channel") {
		t.Errorf("got %v", err)
	}
	if err := runNotifyTest(context.Background(), &out, t.TempDir(), t.TempDir()); err == nil {
		t.Error("no configuration is an error")
	}
	bad := configDir(t, "schema: 2\nkind: server\nplatforme: {}\n", nil)
	if err := runNotifyTest(context.Background(), &out, bad, t.TempDir()); err == nil || !strings.Contains(err.Error(), "invalid") {
		t.Errorf("an invalid configuration: %v", err)
	}
}
