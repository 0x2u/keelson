package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/notify"
	"github.com/0x2u/keelson/agent/internal/store"
)

// publish appends a deployment to the server's event stream, as the contract names it (deployment.created, .updated,
// .finished, with the deployment as the lists show it): the dashboard keeps its lists and its pages current from it.
func (e *Engine) publish(typ apitypes.EventType, dep store.Deployment) {
	data, err := json.Marshal(apitypes.SummaryOf(dep))
	if err == nil {
		_, err = e.st.AddServerEvent(context.Background(), store.ServerEvent{Time: e.now(), Type: string(typ), Ref: dep.Ref, DeploymentID: dep.ID, Data: data})
	}
	if err != nil {
		e.log.Error("record a server event", "type", typ, "id", dep.ID, "err", err)
	}
}

// publishMoved reads a deployment that moved (it waits for something else, it ended) and publishes it: finished when its
// status is final, updated otherwise.
func (e *Engine) publishMoved(id string) {
	dep, err := e.st.GetDeployment(context.Background(), id)
	if err != nil {
		e.log.Error("read a deployment to publish it", "id", id, "err", err)
		return
	}
	typ := apitypes.EventDeploymentUpdated
	if store.Final(dep.Status) {
		typ = apitypes.EventDeploymentFinished
	}
	e.publish(typ, dep)
}

// emit sends one event, if there is anywhere to send it.
func (e *Engine) emit(ev notify.Event) {
	if e.o.Emitter == nil {
		return
	}
	if ev.Server == "" {
		ev.Server = e.serverName()
	}
	if ev.Time.IsZero() {
		ev.Time = e.now()
	}
	e.o.Emitter.Emit(ev)
}

// label is how a notification names a service: project/service, with the environment unless it is production.
func label(ref model.Ref) string {
	if ref.Env == model.EnvProduction {
		return ref.Project + "/" + ref.Service
	}
	return ref.String()
}

// approvalsText is "an approval", "2 approvals".
func approvalsText(n int) string {
	if n == 1 {
		return "an approval"
	}
	return fmt.Sprintf("%d approvals", n)
}

// emitPendingApproval tells the channels a deployment waits for somebody to approve it.
func (e *Engine) emitPendingApproval(dep store.Deployment, gate model.Approvals) {
	by := ""
	if dep.Actor != "" {
		by = " asked by " + dep.Actor
	}
	whom := "somebody"
	switch {
	case gate.Needed > 1 && gate.Self:
		whom = fmt.Sprintf("%d people", gate.Needed)
	case gate.Needed > 1:
		whom = fmt.Sprintf("%d other people", gate.Needed)
	case !gate.Self:
		whom = "somebody else"
	}
	e.emit(notify.Event{
		Type: "deployment.pending_approval", Severity: notify.SeverityInfo, Ref: dep.Ref, DeploymentID: dep.ID, Version: dep.Version,
		Title:   label(dep.Ref) + ": " + versionOf(dep.Version) + " waits for " + approvalsText(gate.Needed),
		Message: "A deployment" + by + " waits for " + whom + " to approve or reject it.",
	})
}

// emitFinished reports how a deployment ended. It works from the record, so the event carries exactly what the history
// shows. The words are the verbs of the product: Deploy and Roll back; a deployment is never a noun in a title.
func (e *Engine) emitFinished(dep store.Deployment) {
	if e.o.Emitter == nil || dep.Trigger == TriggerPreview {
		return // a preview comes and goes with its pull request: the pull request's status says how it went
	}
	rollback := dep.Trigger == TriggerRollback
	name := label(dep.Ref)
	ev := notify.Event{Type: "deployment." + dep.Status, Ref: dep.Ref, DeploymentID: dep.ID, Version: dep.Version, Message: dep.Error}
	switch dep.Status {
	case store.StatusSucceeded:
		ev.Severity = notify.SeverityInfo
		ev.Title = name + " deployed " + versionOf(dep.Version)
		if rollback {
			ev.Title = name + " rolled back to " + versionOf(dep.Version)
		}
		ev.Message = ""
		if dep.FinishedAt != nil && dep.StartedAt != nil {
			ev.Message = fmt.Sprintf("Took %s.", dep.FinishedAt.Sub(*dep.StartedAt).Round(time.Second))
		}
	case store.StatusFailed:
		ev.Severity = notify.SeverityWarning
		ev.Title = name + ": deploy failed"
		if rollback {
			ev.Title = name + ": rollback failed"
		}
		if dep.ServingVersion != "" {
			ev.Message = versionOf(dep.ServingVersion) + " is still serving. " + dep.Error
		}
	case store.StatusRolledBack:
		ev.Severity = notify.SeverityWarning
		ev.Title = name + ": deploy rolled back"
		if rollback {
			ev.Title = name + ": rollback failed"
		}
		ev.Message = versionOf(dep.ServingVersion) + " is serving again. " + dep.Error
	case store.StatusRollbackFailed:
		ev.Severity = notify.SeverityCritical
		ev.Title = name + ": deploy failed and the previous version could not be restored"
		if rollback {
			ev.Title = name + ": rollback failed"
		}
		ev.Message = "The service may be down. " + dep.Error
	default:
		return // cancelled, blocked: what the record says is enough
	}
	e.emit(ev)
}

// shaTag matches a tag that is a full commit hash, which is what a build tags its image with.
var shaTag = regexp.MustCompile(`^[0-9a-f]{40}$`)

// versionOf is how a notification names a version: for an image reference its tag (a commit hash cut to seven
// characters) or the start of its digest, both when it names both; any other version as it is.
func versionOf(version string) string {
	if name, digest, ok := strings.Cut(version, "@sha256:"); ok {
		short := "sha256:" + digest[:min(12, len(digest))]
		if tag := imageTag(name); tag != "" {
			return tag + " (" + short + ")"
		}
		return short
	}
	repo, tag := splitImage(version)
	switch {
	case tag == "" || repo == version:
		return version
	case shaTag.MatchString(tag):
		return tag[:7]
	}
	return tag
}
