package deploy

import (
	"context"
	"fmt"
	"maps"
	"net/url"
	"strings"

	"github.com/0x2u/keelson/agent/internal/model"
)

// rehearse runs the steps that ask for it (`rehearse: true`) on a copy of the managed databases the service uses, before
// any step runs for real: a migration that fails on the data of today fails there, and the database is as it was. What a
// step does besides, an email or a call to another service, happens then too.
func (e *Engine) rehearse(ctx context.Context, r *Run, list []model.Step) error {
	var steps []model.Step
	for _, s := range list {
		if s.Rehearses() {
			steps = append(steps, s)
		}
	}
	if len(steps) == 0 || e.o.Databases == nil {
		return nil
	}
	var copies []copied
	seen := map[string]bool{}
	for _, u := range uses(r.Instance) {
		if u.Database == "" || seen[u.Database] {
			continue
		}
		seen[u.Database] = true
		ref := model.Of(r.Ref.Project, u.Database, r.Ref.Env)
		live, err := e.o.Databases.URL(ref, r.Service.OnHostNetwork())
		if err != nil {
			return fmt.Errorf("rehearsal: database %s: %w", u.Database, err)
		}
		name, drop, err := e.o.Databases.Rehearse(ctx, ref, func(line string) { r.Log.Info("[rehearsal] %s", line) })
		if err != nil {
			return fmt.Errorf("rehearsal: %w; nothing was changed", err)
		}
		if name == "" {
			r.Log.Warn("the migration runs without a rehearsal")
			return nil
		}
		defer func() {
			if err := drop(); err != nil {
				r.Log.Warn("%v", err)
			}
		}()
		copies = append(copies, copied{live: live, name: name, variables: nameVariables(r.Instance, u.Database)})
	}
	if len(copies) == 0 {
		r.Log.Warn("`rehearse` has nothing to copy: the service uses no managed database")
		return nil
	}
	for i, s := range steps { // what a step sets itself goes the same way; the service keeps its own
		run := *s.Run
		run.Env = maps.Clone(run.Env)
		onCopies(run.Env, copies)
		steps[i].Run = &run
	}
	started := e.now()
	if err := e.runSteps(ctx, r, steps, true, copies); err != nil {
		return fmt.Errorf("on a copy of the database: %w; the database itself was not touched", err)
	}
	r.Log.Info("the rehearsal passed on a copy of the database in %s", e.now().Sub(started).Round(1e6))
	return nil
}

// copied is a database that has a copy: its URL, the name of the copy, on the same server, and the variables that hold
// the name alone.
type copied struct {
	live, name string
	variables  []string
}

// nameVariables are the variables that receive the name of a database.
func nameVariables(in Instance, database string) (out []string) {
	for _, u := range uses(in) {
		if name := u.AddressVariables()["database"]; u.Database == database && name != "" {
			out = append(out, name)
		}
	}
	return out
}

// onCopies points every variable that holds the address of a copied database to its copy, whatever gave the variable: a
// step that finds the live address in one of its secrets must not reach it either.
func onCopies(env map[string]string, copies []copied) {
	for _, c := range copies {
		live, err := url.Parse(c.live)
		if err != nil {
			continue
		}
		for name, value := range env {
			if !strings.Contains(value, live.Host) {
				continue
			}
			if u, err := url.Parse(value); err == nil && u.Host == live.Host && u.Path == live.Path {
				u.Path, u.RawPath = "/"+c.name, ""
				env[name] = u.String()
			}
		}
		for _, name := range c.variables {
			if _, ok := env[name]; ok {
				env[name] = c.name
			}
		}
	}
}
