package databases

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/explore"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/store"
)

// exploreService is a database service for the project file given, on a real engine.
func exploreService(t *testing.T, project string, conns Connections, agentBin string) *Service {
	t.Helper()
	projects, issues := model.ParseProjects([]byte(project), "shop.yaml")
	if projects == nil {
		t.Fatalf("project: %+v", issues)
	}
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	svc := New(Options{Store: st, Engine: docker.NewAdmin("/var/run/docker.sock"), Connections: conns, DataDir: filepath.Join(dir, "data"), AgentBinary: agentBin, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	svc.Reload((&model.Config{Projects: projects}).Instances(), nil)
	t.Cleanup(func() { svc.Shutdown(time.Minute) })
	return svc
}

func explorePage(t *testing.T, svc *Service, q apitypes.ExploreRowsRequest) apitypes.ExploreRows {
	t.Helper()
	p, err := svc.ExploreRows(context.Background(), shopRef, q)
	if err != nil {
		t.Fatalf("%+v: %v", q, err)
	}
	return p
}

func cellText(c apitypes.ExploreCell) string {
	if c.Value == nil {
		return ""
	}
	return *c.Value
}

// TestRealDockerExplorePostgres reads a real PostgreSQL through the explorer: its overview, a page with a hidden column
// then revealed, a filter whose value is SQL, and a write that the read-only transaction refuses. It needs Docker with
// postgres:16-alpine and only runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerExplorePostgres(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	const image = "postgres:16-alpine"
	suffix := fmt.Sprintf("%d", os.Getpid())
	network, server := "kv-explore-net-"+suffix, "kv-explore-pg-"+suffix
	dockerOut(t, "network", "create", network)
	t.Cleanup(func() { exec.Command("docker", "network", "rm", network).Run() })
	dockerOut(t, "run", "-d", "--name", server, "--network", network, "-e", "POSTGRES_PASSWORD=kv-secret", "-e", "POSTGRES_USER=shop", "-e", "POSTGRES_DB=shop", image)
	t.Cleanup(func() { exec.Command("docker", "rm", "-f", "-v", server).Run() })
	ready := false
	for i := 0; i < 60 && !ready; i++ {
		if exec.Command("docker", "exec", server, "pg_isready", "-U", "shop", "-d", "shop").Run() == nil {
			time.Sleep(2 * time.Second)
			ready = exec.Command("docker", "exec", server, "pg_isready", "-U", "shop", "-d", "shop").Run() == nil
		}
		if !ready {
			time.Sleep(time.Second)
		}
	}
	if !ready {
		t.Fatal("the PostgreSQL server did not come up")
	}
	dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop", "-qc", `
		CREATE TABLE customers (id serial PRIMARY KEY, email text NOT NULL, password_hash text);
		INSERT INTO customers (email, password_hash) VALUES ('a@x.fr', 'h1'), ('b@x.fr', 'h2');
		CREATE TABLE orders (id bigserial PRIMARY KEY, customer_id int REFERENCES customers(id), total numeric(10,2), note text, receipt bytea);
		INSERT INTO orders (customer_id, total, note, receipt) SELECT 1 + g % 2, g * 1.5, repeat('n', g * 300), '\xdeadbeef' FROM generate_series(1, 12) g;
		CREATE INDEX ON orders (customer_id); ANALYZE;`)

	conns := &fakeConns{conns: map[string]fakeConn{"postgres/main": {secret: map[string]string{"password": "kv-secret"}}}}
	svc := exploreService(t, fmt.Sprintf(`schema: 2
project: shop
services:
  db:
    kind: database
    engine: postgres
    host: %s
    database: shop
    user: shop
    network: %s
    version: 16
    uses: [{connection: postgres/main}]
`, server, network), conns, "")
	ctx := context.Background()
	if err := svc.ensureImage(ctx, image, nil); err != nil {
		t.Fatal(err)
	}

	o, err := svc.Explore(ctx, shopRef)
	if err != nil {
		t.Fatal(err)
	}
	if o.Engine != "postgres" || o.ServerVersion == "" || o.SizeBytes == 0 || len(o.Tables) != 2 || o.Tables[0].Name != "orders" || o.Tables[0].Indexes != 2 {
		t.Fatalf("overview = %+v", o)
	}

	p := explorePage(t, svc, apitypes.ExploreRowsRequest{Table: "customers"})
	if len(p.Rows) != 2 || !p.Rows[0][2].Hidden || cellText(p.Rows[0][1]) != "a@x.fr" {
		t.Fatalf("customers: %+v", p.Rows)
	}
	if r := explorePage(t, svc, apitypes.ExploreRowsRequest{Table: "customers", Reveal: true}); cellText(r.Rows[1][2]) != "h2" {
		t.Fatalf("revealed: %+v", r.Rows)
	}
	o2 := explorePage(t, svc, apitypes.ExploreRowsRequest{Table: "orders", Limit: 5, Filter: &apitypes.ExploreFilter{Column: "customer_id", Op: apitypes.FilterEquals, Value: "2"}})
	if len(o2.Rows) != 5 || !o2.More || len(cellText(o2.Rows[0][3])) != 300 || o2.Rows[0][4].Value != nil || *o2.Rows[0][4].SizeBytes != 4 {
		t.Fatalf("orders: more=%v %+v", o2.More, o2.Rows[0])
	}
	for _, v := range []string{"a@x.fr' OR '1'='1", `a@x.fr \g DROP TABLE customers`} {
		if r := explorePage(t, svc, apitypes.ExploreRowsRequest{Table: "customers", Filter: &apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterEquals, Value: v}}); len(r.Rows) != 0 {
			t.Fatalf("%q was read as SQL: %+v", v, r.Rows)
		}
	}
	if _, err := svc.ExploreRows(ctx, shopRef, apitypes.ExploreRowsRequest{Table: "nope"}); !errors.Is(err, explore.ErrUnknownTable) {
		t.Fatalf("unknown table: %v", err)
	}
	// The transaction is read-only whatever a script would try: the server refuses the write.
	db, _ := svc.database(shopRef)
	db, _ = svc.connect(db)
	if _, err := svc.psqlScript(ctx, db, beginReadOnly+"DELETE FROM customers;\nROLLBACK;\n", nil); err == nil {
		t.Fatal("a write went through the explorer's transaction")
	}
	if n := dockerOut(t, "exec", server, "psql", "-U", "shop", "-d", "shop", "-Atc", "SELECT count(*) FROM customers"); n != "2" {
		t.Fatalf("customers left: %s", n)
	}
}

// TestRealDockerExploreSqlite reads a SQLite file through the explorer's container and the real agent binary. It needs
// Docker and only runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerExploreSqlite(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "keelson-agent")
	build := exec.Command("go", "build", "-o", bin, "../../cmd/keelson-agent")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the agent: %v\n%s", err, out)
	}
	appDir := filepath.Join(dir, "app")
	os.MkdirAll(appDir, 0o755)
	file := filepath.Join(appDir, "app.sqlite")
	w, err := sql.Open("sqlite", "file:"+file)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, api_key TEXT)`, `INSERT INTO users (name, api_key) VALUES ('ada', 'k1'), ('bob', 'k2')`} {
		if _, err := w.Exec(s); err != nil {
			t.Fatal(err)
		}
	}
	w.Close()
	svc := exploreService(t, fmt.Sprintf("schema: 2\nproject: shop\nservices:\n  db:\n    kind: database\n    engine: sqlite\n    path: %s\n", file), nil, bin)
	ctx := context.Background()
	if err := svc.ensureImage(ctx, sqliteImage, nil); err != nil {
		t.Fatal(err)
	}
	o, err := svc.Explore(ctx, shopRef)
	if err != nil || len(o.Tables) != 1 || o.Tables[0].Rows != 2 {
		t.Fatalf("overview: %+v %v", o, err)
	}
	p := explorePage(t, svc, apitypes.ExploreRowsRequest{Table: "users", Filter: &apitypes.ExploreFilter{Column: "name", Op: apitypes.FilterContains, Value: "AD"}})
	if len(p.Rows) != 1 || cellText(p.Rows[0][1]) != "ada" || !p.Rows[0][2].Hidden {
		t.Fatalf("users: %+v", p.Rows)
	}
	if _, err := svc.ExploreRows(ctx, shopRef, apitypes.ExploreRowsRequest{Table: "nope"}); !errors.Is(err, explore.ErrUnknownTable) {
		t.Fatalf("a refusal crosses the container: %v", err)
	}
}
