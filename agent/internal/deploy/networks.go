package deploy

import (
	"context"
	"fmt"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
)

// networks says what the containers of a service join: mode is the network they start on ("" is the engine's shared
// bridge) and extra the ones they join besides. run.network wins over the project's own network. On the project's own
// network the managed PostgreSQL comes to them (see JoinNetworks), so that two projects that use it never share a network
// with each other; everywhere else they join the platform's.
func (e *Engine) networks(in Instance) (mode string, extra []string) {
	if ct := in.Container(); ct != nil && ct.Run != nil {
		mode = ct.Run.Network
	}
	if mode == "" {
		if mode = in.Project.PrivateNetwork(); mode != "" {
			return mode, nil
		}
	}
	if db := e.databaseNetwork(in); db != "" && db != mode && mode != "host" {
		extra = []string{db}
	}
	return mode, extra
}

// databaseNetwork is the platform's network the managed databases the service uses are on, "" when it uses none.
func (e *Engine) databaseNetwork(in Instance) string {
	if e.o.Databases == nil {
		return ""
	}
	for _, u := range uses(in) {
		if u.Database == "" {
			continue
		}
		if n := e.o.Databases.Network(model.Of(in.Ref.Project, u.Database, in.Ref.Env)); n != "" {
			return n
		}
	}
	return ""
}

// JoinNetworks is networks, once the project's own network exists and the managed databases the service uses are on it. A
// job's container starts with it too.
func (e *Engine) JoinNetworks(ctx context.Context, in Instance) (mode string, extra []string, err error) {
	mode, extra = e.networks(in)
	if mode == "" || mode != in.Project.PrivateNetwork() {
		return mode, extra, nil
	}
	if _, err := e.eng.EnsureNetwork(ctx, mode, map[string]string{model.LabelProject: in.Ref.Project}); err != nil {
		if strings.Contains(err.Error(), "address pool") {
			err = fmt.Errorf("%w: Docker has no address range left for one more network; remove the unused ones (docker network prune) or widen default-address-pools in /etc/docker/daemon.json", err)
		}
		return "", nil, fmt.Errorf("create the network %s of the project: %w", mode, err)
	}
	if e.databaseNetwork(in) != "" {
		if err := e.o.Databases.Attach(ctx, mode); err != nil {
			return "", nil, fmt.Errorf("connect the managed databases to the network %s: %w", mode, err)
		}
	}
	return mode, extra, nil
}
