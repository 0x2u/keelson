package api

import (
	"reflect"
	"testing"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/model"
)

func TestThePlanOfAServiceSaysWhatEachJobDoesWithTheDefaults(t *testing.T) {
	mem, cpus := model.Size(3<<30), 1.0
	web := &model.Service{Name: "web", Kind: "container", Line: 12, Spec: &model.Container{
		Image: "keelson-local/misterdoudou",
		Build: &model.Build{Dockerfile: "Dockerfile.keelson", Memory: &mem, CPUs: &cpus, Network: "host", On: "humand"},
		Recipe: model.Recipe{BeforeActivate: []model.Step{
			{Name: "backup", Action: model.Action{Backup: "db"}, Line: 30},
			{Name: "migrate", Action: model.Action{Run: &model.RunStep{Use: "build", Command: []string{"npx", "prisma", "migrate", "deploy"}}}, Line: 31},
			{Name: "warm", Action: model.Action{HTTP: &model.HTTPAction{URL: "https://user:pw@shop.example/api/warm?token=secret"}}, Line: 35},
		}},
		Run: &model.Run{Port: model.PortSpec{Container: 3000}, Health: &model.Health{Path: "/api/health"}},
	}}
	p := planOf(web, "humand", true)
	if p.Line != 12 || p.Image != "keelson-local/misterdoudou" {
		t.Errorf("plan %+v", p)
	}
	if want := (&apitypes.BuildPlan{On: "humand", Dockerfile: "Dockerfile.keelson", Memory: mem.String(), CPUs: 1, Network: "host"}); !reflect.DeepEqual(p.Build, want) {
		t.Errorf("build %+v, want %+v", p.Build, want)
	}
	steps := []apitypes.StepPlan{
		{Name: "backup", Action: apitypes.StepBackup, Detail: "db", Line: 30},
		{Name: "migrate", Action: apitypes.StepRun, Detail: "the image of build · npx prisma migrate deploy", Line: 31},
		// Neither the credentials nor the query of a URL are shown.
		{Name: "warm", Action: apitypes.StepHTTP, Detail: "GET https://shop.example/api/warm", Line: 35},
	}
	if !reflect.DeepEqual(p.BeforeActivate, steps) {
		t.Errorf("before_activate %+v", p.BeforeActivate)
	}
	// A routed service is switched (blue/green), with the default soak and drain.
	r := p.Rollout
	if r.Strategy != model.StrategySwitch || r.Port != "3000" || r.Health != "GET /api/health" || r.Soak != model.FormatDuration(model.DefaultSoak) || r.Order != "" {
		t.Errorf("rollout %+v", r)
	}

	// A service no route targets, on fixed host ports, is replaced and never runs twice.
	worker := &model.Service{Name: "worker", Kind: "container", Spec: &model.Container{Image: "ghcr.io/x/worker", Run: &model.Run{Publish: []string{"127.0.0.1:3140:3140"}}}}
	w := planOf(worker, "", false)
	if w.Build != nil || w.Rollout.Strategy != model.StrategyReplace || w.Rollout.Order != model.OrderStopFirst || w.Rollout.Soak != "" {
		t.Errorf("worker plan %+v, rollout %+v", w, w.Rollout)
	}
	// Its fixed ports are given, so that a route to one of them (an upstream) is known to reach it.
	if !reflect.DeepEqual(w.Rollout.Published, []string{"127.0.0.1:3140:3140"}) || r.Published != nil {
		t.Errorf("published %v, web's %v", w.Rollout.Published, r.Published)
	}

	if planOf(&model.Service{Name: "nightly", Kind: "job", Spec: &model.Job{}}, "", false) != nil {
		t.Error("a job has a plan")
	}
}
