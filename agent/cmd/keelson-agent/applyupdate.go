package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"

	"github.com/0x2u/keelson/agent/internal/install"
)

// applyUpdateCmd installs the binary the agent staged and asked for in its update directory. The updater's systemd unit
// runs it as root when the agent leaves a request there; see install.ApplyUpdate for what it checks and where the outcome
// goes. It exits 0 once the outcome, failed or not, is recorded in status.json.
func applyUpdateCmd(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("apply-update", flag.ContinueOnError)
	root := fs.String("root", "", "work under this directory instead of / (testing)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() != 0 {
		return fmt.Errorf("apply-update takes no argument, got %q", fs.Arg(0))
	}
	if *root == "" && os.Geteuid() != 0 {
		return errors.New("run it as root: it is started by the keelson-agent-update systemd unit, not by hand (use install --upgrade)")
	}
	return install.ApplyUpdate(ctx, install.ApplyOptions{Root: *root})
}
