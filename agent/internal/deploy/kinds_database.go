package deploy

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/0x2u/keelson/agent/internal/model"
)

// DatabaseEnsurer creates what a database service needs to exist (the role and the database of a managed one), and drops
// it with everything it holds. Both are idempotent. Main implements it over the manager of the databases.
type DatabaseEnsurer interface {
	Ensure(ctx context.Context, ref model.Ref) error
	Drop(ctx context.Context, ref model.Ref) error
}

// databaseEnsurer holds the ensurer, which is set once the databases are up, after the engine.
type databaseEnsurer struct {
	mu sync.Mutex
	d  DatabaseEnsurer
}

func (h *databaseEnsurer) get() DatabaseEnsurer {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.d
}

// newDatabaseActivator deploys a database service: the deployment makes sure the database exists and records the
// definition. Migrations are the steps a service that uses the database runs before its own activation; the database has
// none of its own.
func newDatabaseActivator(e *Engine) *recordActivator {
	e.dbs = &databaseEnsurer{}
	a := &recordActivator{e: e, kind: "database"}
	a.prepare = func(ctx context.Context, in Instance) error {
		d := e.dbs.get()
		if d == nil {
			return nil
		}
		// An external database is a server somebody else runs: the agent never creates anything on it, the deployment
		// only records the definition.
		if notCreatedHere(in) {
			return nil
		}
		if err := d.Ensure(ctx, in.Ref); err != nil {
			return fmt.Errorf("create the database: %w", err)
		}
		return nil
	}
	return a
}

// ensureDatabases creates the managed databases a service uses that are not there yet: a new project is deployed at once, and
// a preview has databases of its own. Each one of a preview is recorded before it is made: what was created is dropped with
// the preview, whatever the file says by then.
func (e *Engine) ensureDatabases(ctx context.Context, r *Run) error {
	d := e.dbs.get()
	if d == nil {
		return nil
	}
	preview := r.Env.PullRequest != 0
	seen := map[string]bool{}
	for _, u := range uses(r.Instance) {
		if seen[u.Database] || r.Project.Services[u.Database].ManagedEngine() == "" {
			continue
		}
		seen[u.Database] = true
		ref := model.Of(r.Ref.Project, u.Database, r.Ref.Env)
		if !preview {
			if e.o.Databases == nil {
				continue
			}
			if _, err := e.o.Databases.URL(ref, false); err == nil {
				continue
			}
			r.Log.Info("%s: the database does not exist yet, it is created", u.Database)
			if err := d.Ensure(ctx, ref); err != nil {
				return fmt.Errorf("create the database %s: %w", u.Database, err)
			}
			continue
		}
		if err := e.st.AddEnvironmentDatabase(ctx, r.Ref.Project, r.Ref.Env, u.Database); err != nil {
			return err
		}
		if err := d.Ensure(ctx, ref); err != nil {
			return fmt.Errorf("create the database %s of the preview: %w", u.Database, err)
		}
		r.Log.Info("%s: the preview uses a database of its own, empty when it was created", u.Database)
	}
	return nil
}

// dropPreviewDatabases drops the databases made for a preview. Its containers are gone by then.
func (e *Engine) dropPreviewDatabases(ctx context.Context, project, env string) error {
	names, err := e.st.EnvironmentDatabases(ctx, project, env)
	if err != nil || len(names) == 0 {
		return err
	}
	d := e.dbs.get()
	if d == nil {
		return errors.New("the databases are not up yet")
	}
	for _, name := range names {
		if err := d.Drop(ctx, model.Of(project, name, env)); err != nil {
			return fmt.Errorf("drop the database %s: %w", name, err)
		}
		if err := e.st.RemoveEnvironmentDatabase(ctx, project, env, name); err != nil {
			return err
		}
	}
	return nil
}

// SetDatabaseEnsurer sets what a deployment of a database service creates the database with. Without one a deployment
// only records the definition.
func (e *Engine) SetDatabaseEnsurer(d DatabaseEnsurer) {
	e.dbs.mu.Lock()
	e.dbs.d = d
	e.dbs.mu.Unlock()
}
