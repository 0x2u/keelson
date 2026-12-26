package build

import (
	"context"
	"time"
)

// The engine's build cache grows with every build and nothing else removes it. It is pruned only while no build runs: a
// build reads and writes it, and one that lost what it is about to use would do its work again or fail.

// cacheEvery is how often the cache is checked besides after a build: what was built by hand counts too.
const cacheEvery = 24 * time.Hour

// pruneTimeout bounds one prune: builds wait for it, and an engine that hangs must not hold them for ever.
const pruneTimeout = 10 * time.Minute

// Idle runs fn while no build runs, holding back the ones that ask meanwhile; it reports false, without running it, when
// one runs.
func (b *Builder) Idle(fn func()) bool {
	if !b.gate.TryLock() {
		return false
	}
	defer b.gate.Unlock()
	fn()
	return true
}

// KeepCache keeps the build cache under the size limit gives (zero: no limit, nothing is done) until ctx ends: it prunes
// after builds and once a day, and hands what each prune freed, or why it failed, to report. A build that runs when its
// turn comes puts it off to that build's end.
func (b *Builder) KeepCache(ctx context.Context, limit func() int64, prune func(context.Context, int64) (int64, error), report func(freed, limit int64, err error)) {
	daily := time.NewTicker(cacheEvery)
	defer daily.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-b.built:
		case <-daily.C:
		}
		keep := limit()
		if keep <= 0 {
			continue
		}
		var freed int64
		var err error
		ran := b.Idle(func() {
			pctx, cancel := context.WithTimeout(ctx, pruneTimeout)
			defer cancel()
			freed, err = prune(pctx, keep)
		})
		if ran && ctx.Err() == nil {
			report(freed, keep, err)
		}
	}
}
