package build

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func mustAcquire(t *testing.T, b *Builder) func() {
	t.Helper()
	release, err := b.Acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return release
}

// waitQueued waits until n builds wait for a slot.
func waitQueued(t *testing.T, b *Builder, n int) {
	t.Helper()
	for range 500 {
		if b.QueueLength() == n {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("queue length %d, want %d", b.QueueLength(), n)
}

func TestTheQueueRunsParallelBuildsAndRefusesBeyondTheLine(t *testing.T) {
	b := NewBuilder(&fakeEngine{}, 2, 1)
	r1, r2 := mustAcquire(t, b), mustAcquire(t, b)

	got := make(chan error, 1)
	go func() {
		release, err := b.Acquire(context.Background())
		if err == nil {
			defer release()
		}
		got <- err
	}()
	waitQueued(t, b, 1)
	if _, err := b.Acquire(context.Background()); !errors.Is(err, ErrBuildQueueFull) {
		t.Fatalf("a build beyond the line must be refused: %v", err)
	}
	select {
	case <-got:
		t.Fatal("the waiting build started while both slots were taken")
	case <-time.After(20 * time.Millisecond):
	}
	r1()
	if err := <-got; err != nil {
		t.Fatal(err)
	}
	if b.QueueLength() != 0 {
		t.Errorf("queue length %d", b.QueueLength())
	}
	r2()
}

func TestAZeroQueueRefusesAtOnceWhenTheSlotsAreTaken(t *testing.T) {
	b := NewBuilder(&fakeEngine{}, 1, 0)
	release := mustAcquire(t, b)
	if _, err := b.Acquire(context.Background()); !errors.Is(err, ErrBuildQueueFull) {
		t.Fatalf("got %v", err)
	}
	release()
	release() // twice is harmless: it must not free a slot someone else holds
	r2 := mustAcquire(t, b)
	release()
	if _, err := b.Acquire(context.Background()); !errors.Is(err, ErrBuildQueueFull) {
		t.Errorf("a stale release freed the slot of another build: %v", err)
	}
	r2()
}

func TestWaitersAreServedInArrivalOrder(t *testing.T) {
	b := NewBuilder(&fakeEngine{}, 1, 5)
	first := mustAcquire(t, b)
	var (
		mu    sync.Mutex
		order []int
		wg    sync.WaitGroup
	)
	for i := range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release, err := b.Acquire(context.Background())
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			order = append(order, i)
			mu.Unlock()
			release()
		}()
		waitQueued(t, b, i+1)
	}
	first()
	wg.Wait()
	for i, got := range order {
		if got != i {
			t.Fatalf("order %v", order)
		}
	}
}

func TestACancelledWaitLeavesTheLineWithoutLosingASlot(t *testing.T) {
	b := NewBuilder(&fakeEngine{}, 1, 1)
	release := mustAcquire(t, b)
	ctx, cancel := context.WithCancel(context.Background())
	got := make(chan error, 1)
	go func() { _, err := b.Acquire(ctx); got <- err }()
	waitQueued(t, b, 1)
	cancel()
	if err := <-got; !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
	if b.QueueLength() != 0 {
		t.Errorf("the cancelled build still waits: %d", b.QueueLength())
	}
	release()
	// The slot is free again and the line is empty: nothing leaked.
	r := mustAcquire(t, b)
	r()
	r = mustAcquire(t, b)
	r()
}

func TestNonsensicalSizesStillGiveOneSlot(t *testing.T) {
	b := NewBuilder(&fakeEngine{}, 0, -3)
	release := mustAcquire(t, b)
	if _, err := b.Acquire(context.Background()); !errors.Is(err, ErrBuildQueueFull) {
		t.Errorf("got %v", err)
	}
	release()
}
