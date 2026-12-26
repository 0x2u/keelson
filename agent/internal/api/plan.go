package api

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

// planOf is the pipeline of a service as its file writes it, with the defaults the engine applies (the strategy, the
// soak, the drain), for the pages that show it next to how it last ran. buildOn is the server that builds when it is not
// this one; routed says a route targets the service. Databases have none, nor have the jobs that are not built.
func planOf(svc *model.Service, buildOn string, routed bool) *apitypes.ServicePlan {
	p := &apitypes.ServicePlan{Line: svc.Line, Steps: []apitypes.StepPlan{}, Publish: []apitypes.PublishPlan{}}
	var recipe *model.Recipe
	switch spec := svc.Spec.(type) {
	case *model.Container:
		recipe = &spec.Recipe
		p.Image = spec.Image
		if spec.Build != nil {
			p.Build = buildPlanOf(spec.Build, buildOn)
		}
		p.Rollout = rolloutPlanOf(spec, routed)
	case *model.Static:
		recipe = &spec.Recipe
	case *model.Files:
		recipe = &spec.Recipe
		p.Steps = stepPlans(spec.Steps)
	case *model.Job:
		if spec.Build == nil {
			return nil
		}
		recipe = &model.Recipe{}
		p.Build = buildPlanOf(spec.Build, "")
	default:
		return nil
	}
	p.BeforeBuild = stepPlans(recipe.BeforeBuild)
	p.BeforeActivate = stepPlans(recipe.BeforeActivate)
	p.AfterActivate = stepPlans(recipe.AfterActivate)
	for _, t := range recipe.Publish {
		from := t.From
		if from == nil {
			from = []string{}
		}
		p.Publish = append(p.Publish, apitypes.PublishPlan{Target: t.Target, Connection: t.Connection, To: t.To, From: from})
	}
	return p
}

func buildPlanOf(b *model.Build, on string) *apitypes.BuildPlan {
	out := &apitypes.BuildPlan{On: on, Preset: b.Preset, Network: b.Network, Database: b.Database}
	if b.Preset == "" {
		out.Dockerfile = b.Dockerfile
		if out.Dockerfile == "" {
			out.Dockerfile = "Dockerfile"
		}
	}
	if b.Memory != nil {
		out.Memory = b.Memory.String()
	}
	if b.CPUs != nil {
		out.CPUs = *b.CPUs
	}
	if b.Timeout != nil {
		out.Timeout = b.Timeout.String()
	}
	return out
}

func rolloutPlanOf(ct *model.Container, routed bool) *apitypes.RolloutPlan {
	r := ct.Run
	strategy := r.EffectiveStrategy(routed)
	out := &apitypes.RolloutPlan{Strategy: strategy, Canary: []int{}, Verify: []string{}}
	if strategy == model.StrategyReplace {
		out.Order = r.EffectiveOrder()
	} else {
		out.Soak = model.FormatDuration(r.SoakFor(strategy))
		out.Drain = model.FormatDuration(r.DrainFor(strategy))
	}
	if n := ct.Copies(); n > 1 {
		out.Replicas, out.Balance = n, r.BalancePolicy()
	}
	if r == nil {
		return out
	}
	switch {
	case r.Port.Container != 0:
		out.Port = strconv.Itoa(r.Port.Container)
	case len(r.Port.Host) > 0:
		ports := make([]string, len(r.Port.Host))
		for i, n := range r.Port.Host {
			ports[i] = strconv.Itoa(n)
		}
		out.Port = "host " + strings.Join(ports, "/")
		if r.Port.Env != "" {
			out.Port += " (" + r.Port.Env + ")"
		}
	}
	out.Health = healthText(r.Health)
	if r.Canary != nil {
		out.Canary = append(out.Canary, r.Canary.Steps...)
	}
	for _, v := range r.Verify {
		out.Verify = append(out.Verify, v.Path)
	}
	if len(r.Publish) > 0 {
		out.Published = append([]string{}, r.Publish...)
	}
	return out
}

// healthText is a probe in a few words; "" when the file sets none (the container running is what counts).
func healthText(h *model.Health) string {
	switch {
	case h == nil:
		return ""
	case h.None:
		return "none"
	case h.Path != "":
		return "GET " + h.Path
	case h.HTTP != nil:
		text := "GET " + h.HTTP.Path
		if h.HTTP.Port != 0 {
			text += " on port " + strconv.Itoa(h.HTTP.Port)
		}
		return text
	case h.TCP != nil:
		return fmt.Sprintf("TCP %d", h.TCP.Port)
	case len(h.Exec) > 0:
		return strings.Join(h.Exec, " ")
	case h.Docker:
		return "the image's HEALTHCHECK"
	}
	return ""
}

func stepPlans(steps []model.Step) []apitypes.StepPlan {
	out := make([]apitypes.StepPlan, 0, len(steps))
	for _, s := range steps {
		p := apitypes.StepPlan{Name: s.Name, Line: s.Line}
		switch {
		case s.Run != nil:
			p.Action = apitypes.StepRun
			image := s.Run.Image.Name
			switch {
			case s.Run.Use != "":
				image = "the image of " + s.Run.Use
			case s.Run.Image.Build != "":
				image = s.Run.Image.Build
			}
			p.Detail = strings.TrimSpace(image + " · " + strings.Join(s.Run.Command, " "))
		case len(s.Host) > 0:
			p.Action, p.Detail = apitypes.StepHost, strings.Join(s.Host, " ")
		case s.HTTP != nil:
			method := strings.ToUpper(s.HTTP.Method)
			if method == "" {
				method = "GET"
			}
			// Like a job's description: no query, no credentials in the URL.
			target := "(invalid URL)"
			if u, err := url.Parse(s.HTTP.URL); err == nil {
				target = u.Scheme + "://" + u.Host + u.Path
			}
			p.Action, p.Detail = apitypes.StepHTTP, method+" "+target
		case s.Backup != "":
			p.Action, p.Detail = apitypes.StepBackup, s.Backup
		}
		out = append(out, p)
	}
	return out
}
