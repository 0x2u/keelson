package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/secrets"
)

// notifyTest sends a test message on every channel of the server file and says which ones worked, so a mistyped token is
// found now and not during an incident. It reads the secrets of the connections from the data directory, as the agent
// does.
func notifyTest(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("notify-test", flag.ContinueOnError)
	configDir := fs.String("config-dir", env("KEELSON_CONFIG_DIR", defaultConfigDir), "directory of the configuration: server.yaml and projects.d")
	dataDir := fs.String("data-dir", env("KEELSON_DATA_DIR", "/var/lib/keelson"), "directory of the agent's secrets")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return errors.New("usage: keelson-agent notify-test [--config-dir DIR] [--data-dir DIR]")
	}
	return runNotifyTest(ctx, os.Stdout, *configDir, *dataDir)
}

func runNotifyTest(ctx context.Context, out io.Writer, configDir, dataDir string) error {
	l, err := loadConfigDir(configDir)
	if err != nil {
		return err
	}
	if l.cfg == nil {
		return fmt.Errorf("the configuration in %s is invalid: `keelson-agent config validate --config-dir %s` lists every problem", configDir, configDir)
	}
	// The key of the fingerprints is of no use to a test: nothing here compares one.
	sec, err := secrets.Open(dataDir, []byte("notify-test"))
	if err != nil {
		return fmt.Errorf("open the secrets: %w", err)
	}
	n := notify.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := n.Reload(l.cfg, connections{cfg: func() *model.Config { return l.cfg }, sec: sec}); err != nil {
		return err
	}
	if len(n.Channels()) == 0 {
		return errors.New("no notification channel is configured: add notifications.channels to the server file")
	}
	failed := 0
	for _, r := range n.Test(ctx) {
		if r.Err != nil {
			failed++
			fmt.Fprintf(out, "FAIL  %s: %v\n", r.Channel, r.Err)
		} else {
			fmt.Fprintf(out, "ok    %s\n", r.Channel)
		}
	}
	if failed > 0 {
		return fmt.Errorf("%d channel(s) failed", failed)
	}
	return nil
}
