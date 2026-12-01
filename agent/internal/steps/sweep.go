package steps

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// SweepEngine is the part of the Docker engine Sweep needs.
type SweepEngine interface {
	ListByLabel(ctx context.Context, label string) ([]docker.Container, error)
	Inspect(ctx context.Context, id string) (*docker.Detail, error)
	Wait(ctx context.Context, id string) (int, error)
	RemoveThrowaway(ctx context.Context, id string) error
}

// Sweep removes the throwaway containers of steps that an agent which died left behind, found by their labels. One that
// has exited is removed at once. One that is still running is the exception: cutting a migration in half leaves the
// database in a state the next attempt refuses to start from, so it is given the rest of its own timeout (recorded in its
// LabelStepTimeout) to finish, in the background, and removed then, forcibly if it is still running. The returned channel
// closes once every such wait has ended; the caller may ignore it.
func Sweep(ctx context.Context, eng SweepEngine, log *slog.Logger) (<-chan struct{}, error) {
	var wg sync.WaitGroup
	done := make(chan struct{})
	defer func() {
		go func() {
			wg.Wait()
			close(done)
		}()
	}()
	list, err := eng.ListByLabel(ctx, model.LabelRole+"="+model.RoleStep)
	if err != nil {
		return done, err
	}
	for _, c := range list {
		if c.State == "running" {
			log.Warn("a step is still running after an agent restart: leaving it to finish", "container", c.Name)
			wg.Add(1)
			go func() {
				defer wg.Done()
				removeWhenDone(ctx, eng, log, c)
			}()
			continue
		}
		log.Warn("removing a leftover step container", "container", c.Name)
		if err := eng.RemoveThrowaway(ctx, c.Name); err != nil && !docker.IsNotFound(err) {
			return done, err
		}
	}
	return done, nil
}

// removeWhenDone waits for the running container c to exit, for as long as is left of the step's timeout counted from when
// it started, then removes it. It gives up without removing anything when ctx ends (the agent shuts down; the next start
// sweeps again) or when the engine cannot be asked.
func removeWhenDone(ctx context.Context, eng SweepEngine, log *slog.Logger, c docker.Container) {
	budget := timeoutLabel(c.Labels)
	det, err := eng.Inspect(ctx, c.Name)
	switch {
	case docker.IsNotFound(err):
		return
	case err == nil && det.State.StartedAt != nil:
		budget -= time.Since(*det.State.StartedAt)
	}
	waitCtx, cancel := context.WithTimeout(ctx, max(budget, 0))
	defer cancel()
	_, err = eng.Wait(waitCtx, c.Name)
	switch {
	case ctx.Err() != nil, docker.IsNotFound(err):
		return
	case err != nil && waitCtx.Err() == nil:
		log.Warn("could not wait for a leftover step container", "container", c.Name, "err", err)
		return
	}
	rmCtx, rmCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer rmCancel()
	if err := eng.RemoveThrowaway(rmCtx, c.Name); err != nil && !docker.IsNotFound(err) {
		log.Warn("could not remove a leftover step container", "container", c.Name, "err", err)
	}
}

// timeoutLabel reads back the timeout recorded on a step's container. A container without a usable record is given the
// longest timeout a step may have.
func timeoutLabel(labels map[string]string) time.Duration {
	t, err := time.ParseDuration(labels[LabelStepTimeout])
	if err != nil || t <= 0 || t > model.MaxStepTimeout {
		return model.MaxStepTimeout
	}
	return t
}
