package deploy

import (
	"context"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
)

// drain waits between the traffic switch and the soak.
//
// A reload only signals the proxy: for a few milliseconds a worker that has not yet taken the new configuration can
// still send a request to the old upstream. Stopping the old container at that instant turns those requests into 502s
// (seen against a real nginx under a request every 20 ms: three in 1,648). Waiting a moment first is what makes the
// switch lossless; it also lets requests already under way on the old version complete.
func drain(ctx context.Context, r *Run, wait time.Duration) {
	if wait <= 0 {
		return
	}
	ro := r.Detail.Rollout // beginRollout planned the drain
	now := r.e.now().UTC()
	ro.Drain.Status, ro.Drain.StartedAt = apitypes.RolloutRunning, &now
	r.rolloutMoved(apitypes.RolloutDrainStarted, 0, "")
	r.Log.Info("letting the previous version finish what it is serving (%s)", wait)
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
	}
	r.endPeriod(ro.Drain, nil)
	r.slotTo(ro.Previous, apitypes.SlotStandby)
	r.rolloutMoved(apitypes.RolloutDrainEnded, 0, "")
}
