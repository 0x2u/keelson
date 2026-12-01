package steps

import (
	"context"
	"strings"

	"github.com/0x2u/keelson/agent/internal/hostexec"
)

// runHost runs the step's command on the server through hostexec: no shell, without the agent's own KEELSON_* variables
// (they hold its secrets), in the workspace when the step has one.
func (r *DockerRunner) runHost(ctx context.Context, req Request, o *output) error {
	o.note("running %s on the host", strings.Join(req.Step.Host, " "))
	return hostexec.Run(ctx, req.Step.Host, req.Workspace, environ(req.Env, identity(req)), o.line)
}
