package api

import (
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

// The triggers a service view shows are the ones the engine deploys on (deploy.effectiveTriggers): an environment's `on`
// overrides the service's.
func TestTheTriggersShownAreTheOnesThatDeploy(t *testing.T) {
	own := &model.Common{On: &model.Triggers{Watch: true}}
	env := &model.Env{On: &model.Triggers{Push: &model.PushTrigger{Branches: []string{"develop"}}}}
	if got := effectiveTriggers(own, env); got != env.On {
		t.Errorf("with an environment's triggers the view shows %+v", got)
	}
	if got := effectiveTriggers(own, &model.Env{}); got != own.On {
		t.Errorf("without them it shows %+v", got)
	}
}
