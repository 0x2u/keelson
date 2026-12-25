package deploy

import (
	"context"
	"fmt"
	"slices"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// maxQueued is how many deployments of one service may wait for their turn when concurrency.cancel_pending is off.
const maxQueued = 10

// slot is the turn of one service of an environment: the deployment (or other operation) that holds it and the
// deployments waiting for it, in the order they were asked.
type slot struct {
	running string
	queue   []string
}

// holdPrefix marks a slot held by something that is not a deployment (a start, a restart, a removal).
const holdPrefix = "op:"

// cancelPending says whether a newer waiting deployment replaces an older one: concurrency.cancel_pending, true unless
// the file says otherwise.
func cancelPending(in Instance) bool {
	c := in.Common().Concurrency
	return c == nil || c.CancelPending == nil || *c.CancelPending
}

// hold takes the turn of ref for something that is not a deployment, and reports false when it is taken: a deployment
// runs, or another operation holds it. The returned function gives the turn back, and lets the next deployment run.
func (e *Engine) hold(ref model.Ref, what string) (release func(), ok bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if s := e.slots[ref]; s != nil {
		return nil, false
	}
	e.slots[ref] = &slot{running: holdPrefix + what}
	return func() { e.advance(ref) }, true
}

// enqueue gives the deployment its turn: it runs at once when nothing holds the service, and waits otherwise. The
// deployment is pending in the store; it moves to running when its turn comes. A newer deployment replaces the one that
// waits unless the service asks for a queue.
func (e *Engine) enqueue(in Instance, id string) error {
	ref := in.Ref
	e.mu.Lock()
	s := e.slots[ref]
	if s == nil {
		e.slots[ref] = &slot{running: id}
		e.wg.Add(1)
		e.mu.Unlock()
		go e.runSlot(ref, id)
		return nil
	}
	var replaced []string
	if cancelPending(in) {
		replaced, s.queue = s.queue, nil
	} else if len(s.queue) >= maxQueued {
		e.mu.Unlock()
		return ErrQueueFull
	}
	s.queue = append(s.queue, id)
	e.wg.Add(1)
	e.mu.Unlock()

	if err := e.st.SetWaiting(context.Background(), id, store.WaitSlot); err != nil {
		e.log.Error("record that a deployment waits for its turn", "id", id, "err", err)
	}
	e.event(id, "info", "waiting for %s: a deployment of it is running", ref)
	e.publishMoved(id)
	for _, old := range replaced {
		e.cancelQueued(old, "replaced by a newer deployment of "+ref.String()+" ("+id+")")
	}
	return nil
}

// enqueueIdle runs a deployment only when nothing of its service runs or waits: what the agent asks for on its own never
// waits behind, nor replaces, what somebody asked for.
func (e *Engine) enqueueIdle(in Instance, id string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.slots[in.Ref] != nil {
		return ErrBusy
	}
	e.slots[in.Ref] = &slot{running: id}
	e.wg.Add(1)
	go e.runSlot(in.Ref, id)
	return nil
}

// cancelQueued ends a deployment that waited for its turn as cancelled. The caller has removed it from the queue and
// counted it out of e.wg through the slot; this does the record.
func (e *Engine) cancelQueued(id, why string) {
	defer e.wg.Done()
	e.finishCancelled(id, why)
}

// finishCancelled records a pending deployment as cancelled and wakes whoever waits for it.
func (e *Engine) finishCancelled(id, why string) {
	if err := e.st.Finish(context.Background(), id, store.StatusCancelled, why, "", e.now()); err != nil {
		e.log.Error("record a cancelled deployment", "id", id, "err", err)
		return
	}
	e.event(id, "warn", "deployment cancelled: %s", why)
	e.announce(id)
}

// runSlot runs the deployment that was given its turn, then the ones that waited behind it.
func (e *Engine) runSlot(ref model.Ref, id string) {
	defer e.wg.Done()
	e.execute(id)
	if next := e.nextInLine(ref, id); next != "" {
		e.wg.Add(1)
		go e.runSlot(ref, next)
	}
}

// nextInLine ends the turn of the deployment that ran and returns the one that goes next, "" when none waits.
func (e *Engine) nextInLine(ref model.Ref, ended string) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.swapping, ref) // a swap window nobody closed ends with the deployment
	s := e.slots[ref]
	if s == nil || s.running != ended {
		return ""
	}
	if len(s.queue) == 0 {
		delete(e.slots, ref)
		return ""
	}
	s.running, s.queue = s.queue[0], s.queue[1:]
	return s.running
}

// advance ends the turn of an operation that is not a deployment, and starts the next deployment.
func (e *Engine) advance(ref model.Ref) {
	e.mu.Lock()
	s := e.slots[ref]
	if s == nil {
		e.mu.Unlock()
		return
	}
	delete(e.swapping, ref)
	if len(s.queue) == 0 {
		delete(e.slots, ref)
		e.mu.Unlock()
		return
	}
	s.running, s.queue = s.queue[0], s.queue[1:]
	next := s.running
	e.mu.Unlock()
	go e.runSlot(ref, next) // already counted in e.wg when it was queued
}

// busyRef reports whether a deployment or an operation holds the turn of ref.
func (e *Engine) busyRef(ref model.Ref) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.slots[ref] != nil
}

// announce publishes how the deployment ended, closes the channel of whoever waits for it to end, and forgets what the
// engine kept in memory for it. The event comes first: whoever the end wakes finds it in the stream.
func (e *Engine) announce(id string) {
	e.publishMoved(id)
	e.mu.Lock()
	ch := e.waiters[id]
	delete(e.waiters, id)
	delete(e.requests, id)
	delete(e.running, id)
	delete(e.cancelled, id)
	e.mu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// Cancel stops a deployment: one that waits is cancelled at once; one that runs is told to stop, and ends cancelled
// when it had changed nothing yet, and rolled back (or as failed as it was) when it had. A deployment that has ended
// is not cancelled.
func (e *Engine) Cancel(ctx context.Context, id, who string) error {
	dep, err := e.st.GetDeployment(ctx, id)
	if err != nil {
		return err
	}
	switch {
	case store.Final(dep.Status):
		return fmt.Errorf("%w: it is %s", ErrNotPending, dep.Status)
	case dep.Status == store.StatusRunning:
		e.mu.Lock()
		cancel := e.running[id]
		if cancel != nil {
			e.cancelled[id] = true
		}
		e.mu.Unlock()
		if cancel == nil {
			return ErrNotPending
		}
		e.event(id, "warn", "cancellation requested")
		cancel()
		return nil
	}
	// Pending: waiting for its turn, or for an approval.
	e.mu.Lock()
	queued := false
	if s := e.slots[dep.Ref]; s != nil {
		if i := slices.Index(s.queue, id); i >= 0 {
			s.queue = slices.Delete(s.queue, i, i+1)
			queued = true
		}
	}
	e.mu.Unlock()
	why := "cancelled"
	if who != "" {
		why += " by " + who
	}
	if queued {
		e.cancelQueued(id, why)
		return nil
	}
	e.finishCancelled(id, why)
	return nil
}

// Approve records who's approval of a deployment that waits for one. With the last one its gate needs, the deployment takes
// its turn like any other. It returns store.ErrAlreadyDecided when it was decided before.
func (e *Engine) Approve(ctx context.Context, id, who string) error {
	dep, err := e.st.GetDeployment(ctx, id)
	if err != nil {
		return err
	}
	left, err := e.st.Decide(ctx, id, store.DecisionApproved, who, e.now())
	if err != nil {
		return err
	}
	if left > 0 {
		e.event(id, "info", "approved by %s: waiting for %d more", orUnknown(who), left)
		e.publishMoved(id)
		return nil
	}
	e.event(id, "info", "approved by %s", orUnknown(who))
	in, err := e.instance(ctx, dep.Ref)
	if err != nil {
		e.finishCancelled(id, fmt.Sprintf("approved, but %s is not configured any more", dep.Ref))
		return nil
	}
	e.ensureWaiter(id)
	if err := e.enqueue(in, id); err != nil {
		e.finishCancelled(id, err.Error())
	}
	return nil
}

// Reject refuses a deployment that waits for an approval: it ends cancelled.
func (e *Engine) Reject(ctx context.Context, id, who string) error {
	if _, err := e.st.Decide(ctx, id, store.DecisionRejected, who, e.now()); err != nil {
		return err
	}
	e.event(id, "warn", "rejected by %s", orUnknown(who))
	e.announce(id)
	return nil
}

func orUnknown(who string) string {
	if who == "" {
		return "somebody"
	}
	return who
}
