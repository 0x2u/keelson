package deploy

import (
	"context"
	"fmt"
	"sync"

	"github.com/0x2u/keelson/agent/internal/model"
)

// DatabaseEnsurer creates what a database service needs to exist (the role and the database of a managed one) and is
// idempotent. Main implements it over the manager of the databases.
type DatabaseEnsurer interface {
	Ensure(ctx context.Context, ref model.Ref) error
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
		if db, ok := in.Service.Spec.(*model.Database); ok && !db.Managed {
			return nil
		}
		if err := d.Ensure(ctx, in.Ref); err != nil {
			return fmt.Errorf("create the database: %w", err)
		}
		return nil
	}
	return a
}

// SetDatabaseEnsurer sets what a deployment of a database service creates the database with. Without one a deployment
// only records the definition.
func (e *Engine) SetDatabaseEnsurer(d DatabaseEnsurer) {
	e.dbs.mu.Lock()
	e.dbs.d = d
	e.dbs.mu.Unlock()
}
