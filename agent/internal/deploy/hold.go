package deploy

import (
	"context"
	"fmt"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
)

// reconcileAfterHold is how long pointing the proxy at the containers that were started again may take.
const reconcileAfterHold = 30 * time.Second

// HoldServices takes the turn of every one of the services, or of none: it is what a restore of a volume holds while it
// stops their containers. Until release, no deployment, start, stop or restart moves them (a deployment asked meanwhile
// waits for its turn), and the availability watcher does not judge them. A service whose turn is taken refuses the whole
// hold with ErrBusy. release points the proxy at what runs now, since Docker may give a restarted container another host
// port, and lets the deployments that waited run.
func (e *Engine) HoldServices(refs []model.Ref) (release func(), err error) {
	var held []func()
	for _, ref := range refs {
		r, ok := e.hold(ref, "restore")
		if !ok {
			for _, r := range held {
				r()
			}
			return nil, fmt.Errorf("%s: %w", ref, ErrBusy)
		}
		e.BeginSwap(ref)
		held = append(held, r)
	}
	return func() {
		if len(held) == 0 {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), reconcileAfterHold)
		defer cancel()
		if err := e.Reconcile(ctx); err != nil {
			e.log.Warn("could not reconcile the proxy after a restore", "err", err)
		}
		for _, r := range held {
			r() // advance ends the swap window as well
		}
	}, nil
}
