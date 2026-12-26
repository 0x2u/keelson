package deploy

import (
	"context"
	"strconv"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/pastlogs"
)

// PastLogs keeps the log of a container that is about to be removed (*pastlogs.Store).
type PastLogs interface {
	Keep(ctx context.Context, ref model.Ref, what pastlogs.Log, read pastlogs.Reader) error
	Forget(ref model.Ref) error
}

// keepLogTimeout bounds the copy of a log: a deployment does not wait longer for it.
const keepLogTimeout = 30 * time.Second

// discard removes a container of the service ref for good, after its log was copied aside: the engine deletes the log with
// the container. The copy never keeps a container from going, nor a deployment from ending: when it fails, the agent's log
// says so.
func (e *Engine) discard(ctx context.Context, ref model.Ref, name string) error {
	if e.o.PastLogs != nil {
		if err := e.keepLog(ctx, ref, name); err != nil && !docker.IsNotFound(err) {
			e.log.Warn("could not keep the log of a container that is removed", "service", ref.String(), "container", name, "err", err)
		}
	}
	return e.eng.Remove(ctx, name)
}

func (e *Engine) keepLog(ctx context.Context, ref model.Ref, name string) error {
	// Its own time: a context that is about to end must not lose the log, nor the log use up the time of the removal.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), keepLogTimeout)
	defer cancel()
	det, err := e.eng.Inspect(ctx, name)
	if err != nil {
		return err
	}
	what := pastlogs.Log{Container: name, Version: det.Image, Deployment: det.Labels[model.LabelDeployment]}
	return e.o.PastLogs.Keep(ctx, ref, what, func(ctx context.Context, tail int, fn func(docker.LogLine) error) error {
		return e.eng.Logs(ctx, det.ID, docker.LogOptions{Tail: strconv.Itoa(tail)}, fn)
	})
}

// forgetLogs deletes the logs kept of a service whose environment is removed.
func (e *Engine) forgetLogs(ref model.Ref) {
	if e.o.PastLogs == nil {
		return
	}
	if err := e.o.PastLogs.Forget(ref); err != nil {
		e.log.Warn("could not remove the past logs of a service", "service", ref.String(), "err", err)
	}
}
