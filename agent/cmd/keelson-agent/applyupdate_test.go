package main

import (
	"errors"
	"fmt"
	"testing"

	"github.com/0x2u/keelson/agent/internal/install"
)

func TestARolledBackInstallExitsWithItsOwnStatus(t *testing.T) {
	cause := errors.New("the agent did not come up")
	var exit *exitError
	err := rolledBackExit(fmt.Errorf("%w: %w", install.ErrRolledBack, cause))
	if !errors.As(err, &exit) || exit.code != install.ExitRolledBack || exit.code == exitRefused {
		t.Errorf("got %v", err)
	}
	if err := rolledBackExit(cause); err != cause {
		t.Errorf("another failure keeps the ordinary status: %v", err)
	}
}
