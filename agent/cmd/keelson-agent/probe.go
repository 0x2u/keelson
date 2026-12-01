package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/notify"
)

// probeTimeout bounds a test of a connection: the dashboard waits for it.
const probeTimeout = 10 * time.Second

// probeConnection tests a connection without changing anything, for POST /v2/connections/{type}/{name}/test. Only
// Telegram has a probe (the Bot API's getMe: is the token one the service accepts); every other type is unsupported.
// The answer is a class of failure, never the text of an error, which could quote the token.
func probeConnection(conns connections, client *http.Client) func(ctx context.Context, connection string) apitypes.ConnectionTestResult {
	return func(ctx context.Context, connection string) apitypes.ConnectionTestResult {
		typ, _, _ := strings.Cut(connection, "/")
		if typ != "telegram" {
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeUnsupported}
		}
		nonSecret, secret, ok := conns.Fields(connection)
		if !ok || secret["token"] == "" {
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeRejected}
		}
		api := strings.TrimRight(nonSecret["api_url"], "/")
		if api == "" {
			api = notify.DefaultTelegramAPI
		}
		ctx, cancel := context.WithTimeout(ctx, probeTimeout)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, api+"/bot"+secret["token"]+"/getMe", nil)
		if err != nil {
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeOther}
		}
		resp, err := client.Do(req)
		if err != nil {
			return apitypes.ConnectionTestResult{Reason: failureOf(err)}
		}
		defer resp.Body.Close()
		var body struct {
			OK bool `json:"ok"`
		}
		if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&body) != nil || !body.OK {
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeRejected}
		}
		return apitypes.ConnectionTestResult{OK: true}
	}
}

// failureOf names why a request failed, as the API reports it.
func failureOf(err error) apitypes.ProbeFailure {
	switch notify.Reason(err) {
	case "timeout":
		return apitypes.ProbeTimeout
	case "refused":
		return apitypes.ProbeRefused
	case "rejected":
		return apitypes.ProbeRejected
	}
	return apitypes.ProbeOther
}
