package deploy

import (
	"context"
	"path/filepath"
	"time"

	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/steps"
)

// TriggerWatch is the trigger of a deployment the watcher started: the files of a static or files service changed in the
// project's source directory (`on: {watch: true}`).
const TriggerWatch = "watch"

const (
	// watchEvery is how often the source directories are looked at.
	watchEvery = 10 * time.Second
	// watchSettle is how long the files must stay as they are before they are published: a copy in progress is not.
	watchSettle = 10 * time.Second
)

// watched is what the watcher knows of one service between two looks. It lives in memory: after a restart the files are
// compared with the version that serves, so a change made while the agent was down is published, and nothing else is.
type watched struct {
	// stamp is the last stamp seen and since when it is the same.
	stamp string
	since time.Time
	// handled is the stamp last published, or found to be what serves: it is not looked at again. A deployment of it that
	// failed is not retried until the files change again.
	handled string
	// problem is the last error logged, so that a lasting one is logged once.
	problem string
}

// RunWatcher publishes again, every watchEvery until ctx ends, the static and files services with `on: {watch: true}`
// whose files changed in the project's source directory and then stayed as they are for watchSettle.
func (e *Engine) RunWatcher(ctx context.Context) {
	seen := map[model.Ref]*watched{}
	t := time.NewTicker(watchEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			e.watchOnce(ctx, seen)
		}
	}
}

// watchOnce looks at every watched service once, and forgets the services that are no longer watched.
func (e *Engine) watchOnce(ctx context.Context, seen map[model.Ref]*watched) {
	if e.stopping.Load() {
		return
	}
	cfg := e.config()
	live := map[model.Ref]bool{}
	for _, mi := range cfg.Instances() {
		in := Instance{Instance: mi, Server: cfg.Server}
		globs := watchGlobs(in)
		if globs == nil || !in.Enabled() || in.BuildOnly {
			continue
		}
		live[in.Ref] = true
		w := seen[in.Ref]
		if w == nil {
			w = &watched{}
			seen[in.Ref] = w
		}
		e.watchService(ctx, in, globs, w)
	}
	for ref := range seen {
		if !live[ref] {
			delete(seen, ref)
		}
	}
}

// watchGlobs are the globs of the files a watched service publishes from the project's source directory; nil when the
// service is not watched, or when its files are made by steps (validation refuses that; a file that slipped through is
// not published from the wrong files).
func watchGlobs(in Instance) []string {
	on := effectiveTriggers(in)
	if on == nil || !on.Watch || in.Project.Source == nil || in.Project.Source.Dir == "" {
		return nil
	}
	switch sp := in.Service.Spec.(type) {
	case *model.Static:
		if len(sp.BeforeBuild) == 0 {
			return sp.From
		}
	case *model.Files:
		if len(sp.Steps) == 0 && len(sp.BeforeBuild) == 0 {
			return localGlobs(sp)
		}
	}
	return nil
}

func (e *Engine) watchService(ctx context.Context, in Instance, globs []string, w *watched) {
	dir := in.Project.Source.Dir
	stamp, err := steps.Stamp(dir, globs)
	if err != nil {
		e.watchProblem(in.Ref, w, "read the source directory", err)
		return
	}
	now := e.now()
	if stamp != w.stamp {
		w.stamp, w.since = stamp, now
		return
	}
	if stamp == w.handled || now.Sub(w.since) < watchSettle || e.holds(in.Ref) {
		return
	}
	versions := sitesDir(e.o.DataDir, in.Ref)
	current, err := steps.Current(versions)
	if err != nil {
		e.watchProblem(in.Ref, w, "read the version that serves", err)
		return
	}
	if current != "" {
		same, err := steps.SamePublished(dir, globs, filepath.Join(versions, current))
		if err != nil {
			e.watchProblem(in.Ref, w, "compare the source directory with the version that serves", err)
			return
		}
		if same {
			w.handled, w.problem = stamp, ""
			return
		}
	}
	w.handled, w.problem = stamp, ""
	// The actor is where the change came from: nobody signed it, somebody wrote into the directory.
	id, _, err := e.Deploy(ctx, in.Ref, Request{Trigger: TriggerWatch, Actor: dir})
	if err != nil {
		e.log.Warn("publish the changed files of a watched service", "service", in.Ref.String(), "dir", dir, "err", err)
		return
	}
	e.log.Info("the files of a watched service changed: publishing them", "service", in.Ref.String(), "dir", dir, "deployment", id)
}

// watchProblem logs what stops the watcher from looking at a service, once while it lasts.
func (e *Engine) watchProblem(ref model.Ref, w *watched, what string, err error) {
	if msg := what + ": " + err.Error(); msg != w.problem {
		w.problem = msg
		e.log.Warn("watch: could not "+what, "service", ref.String(), "err", err)
	}
}

// holds reports whether a deployment or another operation holds the service: the watcher waits for its turn instead of
// queueing behind it.
func (e *Engine) holds(ref model.Ref) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.slots[ref] != nil
}
