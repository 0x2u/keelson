package databases

import (
	"context"
	"fmt"
	"strings"

	"github.com/0x2u/keelson/agent/internal/docker"
)

// asideScript starts a PostgreSQL of its own in the container, restores the dump into it and prints the rows of its tables,
// asked for by the query it is given. The server runs as postgres, which it requires, on a socket only; the dump is read as
// root, the only one who may open the staging directory. Nothing outlives the container: there is no need to flush, and no
// parallel worker, since /dev/shm is small.
const asideScript = `set -e
export PGDATA=/var/lib/postgresql/restore-test PGHOST=/tmp PGUSER=postgres PGDATABASE=postgres
mkdir -p "$PGDATA"
chown postgres "$PGDATA"
as_postgres() { su postgres -s /bin/sh -c "$1" >/tmp/server.log 2>&1 || { cat /tmp/server.log >&2; exit 1; }; }
as_postgres "initdb -D $PGDATA -U postgres -A trust -E UTF8"
as_postgres "pg_ctl start -w -t 120 -D $PGDATA -l /tmp/postgres.log -o \"-c listen_addresses= -c unix_socket_directories=/tmp -c fsync=off -c max_parallel_workers=0 -c max_parallel_maintenance_workers=0\""
pg_restore -d postgres --exit-on-error --no-owner --no-privileges /in/dump
exec psql -X -At -v ON_ERROR_STOP=1 -c "$1"
`

// cannotCreateDatabase says whether the role of an external PostgreSQL is known not to have the right to create a database.
// The role is asked about, rather than the refusal read: a server says it in its own language.
func (s *Service) cannotCreateDatabase(ctx context.Context, db resolved, image string) bool {
	if db.Engine != enginePostgres {
		return false
	}
	cmd := append([]string{"psql"}, conn(db, db.Database)...)
	cmd = append(cmd, "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", `select 'rolcreatedb=' || (rolcreatedb or rolsuper) from pg_roles where rolname = current_user`)
	lines, err := s.pg(ctx, db, image, nil, cmd)
	return err == nil && strings.Contains(strings.Join(lines, "\n"), "rolcreatedb=false")
}

// countAside restores the staged dump into a PostgreSQL that lives only for that, in a container without a network, and
// counts the rows of its tables. It is for a role that cannot create a database on its server.
func (s *Service) countAside(ctx context.Context, db resolved, d stagedDump) (counts []tableCount, capped bool, err error) {
	lines, err := s.throwaway(ctx, db, docker.ContainerSpec{
		Image: d.image, Cmd: []string{"sh", "-c", asideScript, "restore-test", tableCountQuery}, Binds: []string{d.dir + ":/in:ro"}, NetworkMode: "none", User: "0:0",
	})
	if err != nil {
		return nil, false, fmt.Errorf("restore into a temporary PostgreSQL: %w", err)
	}
	counts, capped = parseTableCounts(lines)
	return counts, capped, nil
}
