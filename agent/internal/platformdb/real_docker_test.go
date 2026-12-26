package platformdb

import (
	"context"
	"log/slog"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
)

// What a copy between versions could lose: names that need quotes, settings and rights of roles, sequences, large objects,
// views, an extension, a partitioned table, rights on a database.
var awkward = []string{
	`CREATE ROLE "o'dd Role=x" LOGIN CREATEDB PASSWORD 'pw' CONNECTION LIMIT 7`,
	`ALTER ROLE "o'dd Role=x" SET statement_timeout = '9s'`,
	`CREATE DATABASE "we'ird db=1 \x" OWNER "o'dd Role=x"`,
	`REVOKE ALL ON DATABASE "we'ird db=1 \x" FROM PUBLIC`,
	`ALTER DATABASE "we'ird db=1 \x" SET work_mem = '3MB'`,
}

var awkwardTables = []string{
	`CREATE EXTENSION pgcrypto`,
	`CREATE SCHEMA "Sch ema"`,
	`CREATE TABLE "Sch ema"."Ta'ble" (id serial PRIMARY KEY, body text, twice text GENERATED ALWAYS AS (body || body) STORED, tags text[], at timestamptz DEFAULT now())`,
	`INSERT INTO "Sch ema"."Ta'ble" (body, tags) SELECT E'line\n\t' || g || ' é \\', ARRAY['a', NULL] FROM generate_series(1, 5000) g`,
	`CREATE MATERIALIZED VIEW counted AS SELECT count(*) AS n FROM "Sch ema"."Ta'ble"`,
	`CREATE TABLE parts (id int, day date) PARTITION BY RANGE (day)`,
	`CREATE TABLE parts_2026 PARTITION OF parts FOR VALUES FROM ('2026-01-01') TO ('2027-01-01')`,
	`INSERT INTO parts VALUES (1, '2026-05-05')`,
	`SELECT lo_from_bytea(4242, 'large object')`,
	`CREATE FUNCTION f() RETURNS int LANGUAGE sql AS 'SELECT 41 + 1'`,
}

// facts are what must be the same before and after, each a query on the awkward database.
var facts = []string{
	`SELECT md5(string_agg(t::text, '|' ORDER BY id)) FROM "Sch ema"."Ta'ble" t`,
	`SELECT nextval('"Sch ema"."Ta''ble_id_seq"') > 5000`,
	`SELECT n FROM counted`,
	`SELECT count(*) FROM parts`,
	`SELECT convert_from(lo_get(4242), 'UTF8')`,
	`SELECT f()`,
	`SELECT pg_get_userbyid(datdba) || datacl::text FROM pg_database WHERE datname = current_database()`,
	`SELECT rolconnlimit || rolconfig::text || rolcreatedb::text FROM pg_roles WHERE rolname LIKE 'o%'`,
	`SHOW work_mem`,
	`SELECT encode(digest('a', 'md5'), 'hex')`,
}

func TestRealDockerUpgradeKeepsEverything(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	eng := docker.NewAdmin("/var/run/docker.sock")
	ctx := t.Context()
	// The names are those of a real instance: one that is there is somebody's data.
	if _, err := eng.Inspect(ctx, Container); !docker.IsNotFound(err) {
		t.Skipf("this machine has a container %s (%v)", Container, err)
	}
	if exists, err := eng.VolumeExists(ctx, Volume); err != nil || exists {
		t.Skipf("this machine has a volume %s (%v)", Volume, err)
	}
	port, memory := 5442, model.Size(256<<20)
	version := 14
	server := &model.Server{Platform: &model.Platform{Postgres: &model.PostgresPlatform{Version: &version, Port: &port, Memory: &memory}}}
	dir := t.TempDir()
	start := func() *Manager {
		m := New(Options{Engine: eng, DataDir: dir, Log: slog.New(slog.NewTextHandler(t.Output(), nil))})
		m.pollEvery = 200 * time.Millisecond
		m.Reload([]model.Instance{databaseInstance(shopDB, &model.Database{Engine: "postgres", Managed: true})}, server)
		return m
	}
	m := start()
	t.Cleanup(func() {
		// The context of a test has ended when its cleanup runs.
		ctx := context.WithoutCancel(ctx)
		m.Shutdown(time.Minute)
		r := m.recorded()
		for _, name := range []string{Container, upgradeSource, upgradeTarget} {
			if err := eng.RemoveThrowaway(ctx, name); err != nil && !docker.IsNotFound(err) {
				t.Errorf("%s is left behind: %v", name, err)
			}
		}
		volumes := []string{Volume, r.Volume, r.Pending}
		if r.Previous != nil {
			volumes = append(volumes, r.Previous.Volume)
		}
		for _, v := range volumes {
			if v != "" {
				if _, err := eng.RemoveVolume(ctx, v); err != nil {
					t.Errorf("the volume %s is left behind: %v", v, err)
				}
			}
		}
	})
	access, err := m.Ensure(ctx, shopDB)
	if err != nil {
		t.Fatal(err)
	}
	password, err := readSecret(m.superFile())
	if err != nil {
		t.Fatal(err)
	}
	odd := conninfo(`we'ird db=1 \x`)
	run := func(database string, statements ...string) {
		t.Helper()
		for _, q := range statements {
			if _, err := m.query(ctx, Container, versionImage(m.Major()), password, database, time.Minute, q); err != nil {
				t.Fatalf("%s: %v", q, err)
			}
		}
	}
	run("postgres", awkward...)
	run(odd, awkwardTables...)
	look := func() []string {
		t.Helper()
		var out []string
		for _, q := range facts {
			lines, err := m.query(ctx, Container, versionImage(m.Major()), password, odd, time.Minute, q)
			if err != nil {
				t.Fatalf("%s: %v", q, err)
			}
			out = append(out, strings.Join(lines, "\n"))
		}
		return out
	}
	want := look()

	for _, to := range []int{18, 19} {
		from := m.Major()
		if u := upgradeTo(t, m, to, false); u.Phase != UpgradeDone {
			t.Fatalf("%d to %d: %+v", from, to, u)
		} else {
			t.Logf("%d to %d: trial %ds, away %ds", from, to, u.TrialSeconds, u.AwaySeconds)
		}
		if got := look(); !slices.Equal(got, want) {
			t.Errorf("%d to %d changed the data:\n%q\n%q", from, to, want, got)
		}
		// The service gets in with the password it had.
		_, err := docker.RunThrowaway(ctx, eng, m.log, docker.ContainerSpec{
			Name: "keelson-pgadmin-test", Image: versionImage(to), NetworkMode: Network, Env: []string{"PGPASSWORD=" + access.Password.Reveal()}, RestartPolicy: "no",
			Cmd: []string{"psql", "-h", Container, "-U", access.User, "-d", access.Database, "-v", "ON_ERROR_STOP=1", "-c", "CREATE TABLE IF NOT EXISTS seen (n int)"},
		}, func(l string) {
			if strings.Contains(l, "rror") {
				t.Errorf("the service cannot use its database on %d: %s", to, l)
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		if to != 19 {
			if err := m.DropPrevious(ctx); err != nil {
				t.Fatal(err)
			}
		}
	}

	// What 19 was given after the upgrade is not in the data of 18, and is there again on the way forward.
	run("postgres", `CREATE DATABASE later`)
	if err := m.Revert(ctx, 18); err != nil {
		t.Fatal(err)
	}
	names := func() []string {
		t.Helper()
		out, err := m.databaseNames(ctx, Container, versionImage(m.Major()), password)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	if m.Major() != 18 || slices.Contains(names(), "later") {
		t.Errorf("back on %d with %v", m.Major(), names())
	}
	if err := m.Revert(ctx, 19); err != nil || !slices.Contains(names(), "later") {
		t.Errorf("forward again: %v, %v", err, names())
	}

	// An agent that starts later finds the same data.
	m.Shutdown(time.Minute)
	m = start()
	m.Reconcile(ctx)
	if m.Major() != 19 || !slices.Equal(look(), want) {
		t.Errorf("after a restart: %d", m.Major())
	}
}
