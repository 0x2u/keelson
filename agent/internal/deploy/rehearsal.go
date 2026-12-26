package deploy

import (
	"context"
	"errors"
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
		c, err := copyOf(r.Instance, u.Database, live, name)
		if err != nil {
			return fmt.Errorf("rehearsal: %w; nothing was changed", err)
		}
		copies = append(copies, c)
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

// copied is a database that has a copy: its URL, the name of the copy, on the same server, and the variables the uses of
// the database set, each with its value and the one it has for the copy.
type copied struct {
	live, name string
	given      map[string][2]string
}

// copyOf is the copy called name of a database a service uses.
func copyOf(in Instance, database, live, name string) (copied, error) {
	c := copied{live: live, name: name, given: map[string][2]string{}}
	u, err := url.Parse(live)
	if err != nil {
		return c, errors.New("the address of the database could not be read")
	}
	u.Path, u.RawPath = "/"+name, ""
	address, err := model.DatabaseAddress(live)
	if err != nil {
		return c, err
	}
	copied, err := model.DatabaseAddress(u.String())
	if err != nil {
		return c, err
	}
	for _, use := range uses(in) {
		if use.Database == database {
			values := use.Values(copied)
			for name, v := range use.Values(address) {
				c.given[name] = [2]string{v, values[name]}
			}
		}
	}
	return c, nil
}

// onCopies points every variable that holds the address of a copied database to its copy, whatever gave the variable: a
// step that finds the live address in one of its secrets must not reach it either.
func onCopies(env map[string]string, copies []copied) {
	for _, c := range copies {
		live, err := url.Parse(c.live)
		if err != nil {
			continue
		}
		for name, v := range c.given {
			if value, ok := env[name]; ok && value == v[0] {
				env[name] = v[1]
			}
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
	}
}
