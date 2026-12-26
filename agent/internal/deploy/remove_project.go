package deploy

import (
	"context"
	"errors"
	"fmt"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// RemoveProject removes the containers the agent made for a project whose file is gone, and forgets what served. The
// labels say which they are: a container adopted in place carries none, is not the agent's to remove, and stays stopped.
// What cannot be removed is reported and does not keep the rest.
func (e *Engine) RemoveProject(ctx context.Context, project string) error {
	list, err := e.eng.ListByLabel(ctx, model.LabelProject+"="+project)
	if err != nil {
		return err
	}
	var failed []error
	for _, c := range list {
		if c.State == "running" {
			if err := e.eng.Stop(ctx, c.ID, int(model.DefaultStopTimeout.Seconds())); err != nil && !docker.IsNotFound(err) {
				e.log.Warn("could not stop a container of a deleted project", "project", project, "container", c.Name, "err", err)
			}
		}
		if err := e.eng.Remove(ctx, c.ID); err != nil && !docker.IsNotFound(err) {
			failed = append(failed, fmt.Errorf("remove container %s: %w", c.Name, err))
		}
	}
	states, err := e.st.ServiceStates(ctx, project)
	if err != nil {
		return errors.Join(append(failed, err)...)
	}
	for _, st := range states {
		if st.Kind == "container" {
			if err := e.st.DeleteServiceState(ctx, st.Ref); err != nil {
				failed = append(failed, err)
			}
		}
	}
	return errors.Join(failed...)
}
