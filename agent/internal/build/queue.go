package build

import (
	"container/list"
	"context"
	"errors"
	"sync"
)

// ErrBuildQueueFull is returned by Acquire when every build slot is taken and the waiting line is full.
var ErrBuildQueueFull = errors.New("the build queue is full")

// slots is the counted queue of builds: up to parallel run at once, up to queue wait their turn in arrival order.
type slots struct {
	mu       sync.Mutex
	parallel int
	queue    int
	running  int
	waiting  list.List // of chan struct{}, closed when the waiter was given a slot
}

func newSlots(parallel, queue int) *slots {
	return &slots{parallel: max(parallel, 1), queue: max(queue, 0)}
}

// Acquire takes a build slot. It returns at once when one is free, waits when the slots are taken and fewer than queue
// builds wait, and fails with ErrBuildQueueFull otherwise. A cancelled ctx ends the wait with its error. The returned
// function gives the slot back; it is safe to call more than once.
func (b *Builder) Acquire(ctx context.Context) (release func(), err error) {
	s := b.slots
	s.mu.Lock()
	if s.running < s.parallel && s.waiting.Len() == 0 {
		s.running++
		s.mu.Unlock()
		return s.releaser(), nil
	}
	if s.waiting.Len() >= s.queue {
		s.mu.Unlock()
		return nil, ErrBuildQueueFull
	}
	granted := make(chan struct{})
	el := s.waiting.PushBack(granted)
	s.mu.Unlock()

	select {
	case <-granted:
		return s.releaser(), nil
	case <-ctx.Done():
		s.mu.Lock()
		select {
		case <-granted: // the slot was handed over as the context ended: give it to the next one
			s.running--
			s.grantLocked()
		default:
			s.waiting.Remove(el)
		}
		s.mu.Unlock()
		return nil, ctx.Err()
	}
}

// QueueLength is how many builds wait for a slot.
func (b *Builder) QueueLength() int {
	b.slots.mu.Lock()
	defer b.slots.mu.Unlock()
	return b.slots.waiting.Len()
}

func (s *slots) releaser() func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			s.running--
			s.grantLocked()
			s.mu.Unlock()
		})
	}
}

// grantLocked hands the free slots to the waiters, oldest first.
func (s *slots) grantLocked() {
	for s.running < s.parallel && s.waiting.Len() > 0 {
		front := s.waiting.Front()
		s.waiting.Remove(front)
		s.running++
		close(front.Value.(chan struct{}))
	}
}
