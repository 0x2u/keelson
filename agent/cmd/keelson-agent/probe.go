package main

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
)

// probeTimeout bounds a test of a connection: the dashboard waits for it.
const probeTimeout = 10 * time.Second

// probeConnection tests a connection for POST /v2/connections/{type}/{name}/test: a type that is probed (Telegram, a
// Slack webhook, smtp) has the test message sent through it, with the sender alerts go out with, so the answer is about
// the whole path and not only the credentials. bucket tests an s3 one, with the client backups go out with. Every other type is unsupported, and so is an smtp connection with no
// recipient. The answer is a class of failure, never the text of an error.
func probeConnection(conns connections, bucket func(ctx context.Context, connection string) apitypes.ConnectionTestResult, log *slog.Logger) func(ctx context.Context, connection string) apitypes.ConnectionTestResult {
	return func(ctx context.Context, connection string) apitypes.ConnectionTestResult {
		typ, _, _ := strings.Cut(connection, "/")
		if t, ok := model.ConnectionTypeByName(typ); !ok || !t.Probe {
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeUnsupported}
		}
		ctx, cancel := context.WithTimeout(ctx, probeTimeout)
		defer cancel()
		if typ == "s3" {
			return bucket(ctx, connection)
		}
		err := notify.SendTest(ctx, conns.cfg(), conns, connection)
		switch {
		case err == nil:
			return apitypes.ConnectionTestResult{OK: true}
		case errors.Is(err, notify.ErrNoRecipient):
			return apitypes.ConnectionTestResult{Reason: apitypes.ProbeUnsupported}
		}
		// The senders keep secrets out of their errors, so the operator can read why in the agent's log.
		log.Warn("connection test failed", "connection", connection, "err", err)
		return apitypes.ConnectionTestResult{Reason: failureOf(err)}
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
