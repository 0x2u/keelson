// Package confmgr owns a server's configuration directory at run time: it validates and writes changes to server.yaml
// and projects.d/*.yaml, keeps their history, and applies a new configuration to the running agent without a restart.
package confmgr

import (
	"errors"

	"github.com/0x2u/keelson/agent/internal/model"
)

// ErrNotFound is returned for a project file that does not exist.
var ErrNotFound = errors.New("not found")

// InvalidError says the change would leave the configuration invalid. Nothing was written. Issues holds the errors and
// the warnings found.
type InvalidError struct{ Issues model.Issues }

func (e *InvalidError) Error() string {
	for _, i := range e.Issues {
		if i.Severity == model.SeverityError {
			return "the configuration is invalid: " + i.Error()
		}
	}
	return "the configuration is invalid"
}

// ChangedError says the file is not the one the change was based on. Hash is the hash of the file now ("" when it does
// not exist).
type ChangedError struct{ Hash string }

func (e *ChangedError) Error() string { return "the configuration was changed elsewhere" }

// BusyError says a change cannot be applied right now, for a reason that goes away by itself (a deployment that has to
// finish first). Nothing was changed. An Applier returns it from Prepare.
type BusyError struct{ Reason string }

func (e *BusyError) Error() string { return e.Reason }

// Commit is a prepared change of one Applier: the applier has checked that it can follow the new configuration and holds
// what it needs to do so.
type Commit interface {
	// Commit makes the change live. It cannot fail: everything that can fail belongs in Prepare.
	Commit()
	// Rollback drops the prepared change, because the manager or another applier refused it.
	Rollback()
}

// Applier is a part of the agent that follows the configuration.
//
// Prepare checks that next can be applied now and returns the Commit that does it; nothing is live until then. The
// manager asks every applier in order, and when one refuses it rolls the earlier ones back: a change reaches all the
// appliers or none. Prepare returns a *BusyError when the refusal is only about timing. The returned Commit may be nil
// when the applier has nothing to do.
type Applier interface {
	Prepare(old, next *model.Config) (Commit, error)
}
