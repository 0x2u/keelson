package build

import (
	"context"
	"testing"
	"time"
)

// A build reads and writes the cache: nothing is removed from it until the build ends, and then the limit is applied.
func TestTheCacheIsNotPrunedWhileABuildRuns(t *testing.T) {
	eng := &fakeEngine{block: true}
	b := newBuilder(eng, newSite(t, serveArchive(standardArchive(t))))

	type pruned struct{ keep, freed, limit int64 }
	prunes, reports := make(chan int64, 10), make(chan pruned, 10)
	keepCtx, stopKeeping := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.KeepCache(keepCtx, func() int64 { return 100 },
			func(ctx context.Context, keep int64) (int64, error) {
				if _, bounded := ctx.Deadline(); !bounded {
					t.Error("a prune with no time limit: an engine that hangs would hold every build")
				}
				prunes <- keep
				return 7, nil
			},
			func(freed, limit int64, _ error) { reports <- pruned{freed: freed, limit: limit} })
	}()
	defer func() { stopKeeping(); <-done }()

	buildCtx, cancel := context.WithCancel(context.Background())
	built := make(chan error)
	running := make(chan struct{})
	go func() {
		_, err := b.Build(buildCtx, request(testConfig()), func(_, msg string) {
			if msg == BuildingLine("ghcr.io/o/shop:"+testSHA) {
				close(running)
			}
		})
		built <- err
	}()
	<-running
	if b.Idle(func() { t.Error("ran during a build") }) {
		t.Error("the builder says it is idle while it builds")
	}
	// A turn that comes during the build (the daily one) does nothing.
	b.built <- struct{}{}
	for len(b.built) != 0 {
		time.Sleep(time.Millisecond)
	}
	select {
	case <-prunes:
		t.Fatal("pruned while a build ran")
	case <-time.After(20 * time.Millisecond):
	}

	cancel() // the build ends, here in failure: its turn comes all the same
	<-built
	if got := <-reports; got.freed != 7 || got.limit != 100 || <-prunes != 100 {
		t.Errorf("%+v", got)
	}
	if !b.Idle(func() {}) {
		t.Error("still busy after the build")
	}
}

func TestNoLimitPrunesNothing(t *testing.T) {
	b := newBuilder(&fakeEngine{}, nil)
	ctx, cancel := context.WithCancel(context.Background())
	asked := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		b.KeepCache(ctx, func() int64 { asked <- struct{}{}; return 0 },
			func(context.Context, int64) (int64, error) { t.Error("pruned without a limit"); return 0, nil },
			func(int64, int64, error) {})
	}()
	b.built <- struct{}{}
	<-asked
	cancel()
	<-done
}
