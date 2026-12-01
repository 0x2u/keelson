package deploy

import "github.com/0x2u/keelson/agent/internal/model"

// BeginSwap opens a swap window for ref: the serving container is about to be replaced, so for a while it is expected to
// stop, restart or be unhealthy and the availability watcher must not judge it. Call it right before the step that takes
// the serving container away (the traffic switch of a blue/green service, the stop of the serving container of one
// replaced in place) and call EndSwap when the replacement has settled (soak and drain included, or the switch was
// undone). The calls are counted, so windows nest; they are safe from any goroutine.
//
// Only the window is muted: the live container is watched during the pull, the build and the steps of a deployment, so a
// crash of the service during a nine-minute build is still reported. A window nobody closes ends with the deployment's
// turn (see nextInLine), so a forgotten EndSwap cannot mute a service for good.
func (e *Engine) BeginSwap(ref model.Ref) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.swapping[ref]++
}

// EndSwap closes the window BeginSwap opened.
func (e *Engine) EndSwap(ref model.Ref) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.swapping[ref] <= 1 {
		delete(e.swapping, ref)
		return
	}
	e.swapping[ref]--
}

// SwapOpen reports whether the serving container of ref is being replaced right now: it is what the availability watcher
// asks before it judges a service.
func (e *Engine) SwapOpen(ref model.Ref) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.swapping[ref] > 0 && e.slots[ref] != nil
}
