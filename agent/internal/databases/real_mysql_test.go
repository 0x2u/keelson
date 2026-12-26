package databases

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"filippo.io/age"

	"github.com/0x2u/keelson/agent/internal/apitypes"
	"github.com/0x2u/keelson/agent/internal/docker"
	"github.com/0x2u/keelson/agent/internal/model"
	"github.com/0x2u/keelson/agent/internal/platformdb"
	"github.com/0x2u/keelson/agent/internal/store"
)

// What a copy of a MySQL database could lose: names that need quotes, bytes, line ends, a value longer than a line of a log,
// what belongs to a user, a body with its own delimiter.
var mysqlSource = []string{
	"CREATE TABLE users (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(190) UNIQUE, password VARCHAR(100), raw BLOB, body LONGTEXT, at TIMESTAMP(6) NULL, price DECIMAL(10,2), ok TINYINT(1), kind ENUM('a','b'), meta JSON)",
	"INSERT INTO users (email, password, raw, body, price, ok, kind, meta) VALUES ('ana@example.org', 'hunter2', UNHEX('00FF1A0A0D27'), CONCAT('é 🦊 ''q'' \\\\ \\r\\n', REPEAT('x', 3000000)), 9.90, 1, 'a', '{\"k\": [1, null]}'), ('bob@example.org', NULL, NULL, 'DEFINER=`root`@`%` x\\nCREATE DEFINER=`a`@`%` y', -1, 0, 'b', NULL)",
	"CREATE TABLE `odd ``name é` (`a b` INT, `c``d` VARCHAR(10), KEY `k` (`a b`))",
	"INSERT INTO `odd ``name é` VALUES (1, 'x'), (2, NULL), (3, 'z')",
	"CREATE TABLE log (n INT)",
	"CREATE TRIGGER users_log AFTER INSERT ON users FOR EACH ROW INSERT INTO log VALUES (NEW.id)",
	"CREATE VIEW emails AS SELECT id, email FROM users",
	"CREATE FUNCTION twice(n INT) RETURNS INT DETERMINISTIC RETURN n * 2",
	"CREATE PROCEDURE fill() INSERT INTO log VALUES (-1)",
	"CREATE EVENT tidy ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM log",
}

// mysqlFacts are what must be the same in a copy.
const mysqlFacts = "SELECT id, email, HEX(raw), MD5(body), LENGTH(body), price, ok, kind, meta FROM users ORDER BY id; " +
	"SELECT * FROM `odd ``name é` ORDER BY 1; SELECT COUNT(*) FROM emails; SELECT twice(21); " +
	"SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE(); " +
	"SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = DATABASE(); " +
	"SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY 1"

// TestRealDockerMySQL runs the platform's MySQL and does to a database everything that can be done to one: a backup, its
// test, restores beside the live database and over it, a copy onto another, a rehearsal, the explorer, a new password and
// the end. It needs Docker, and only runs when KEELSON_DOCKER_TEST is set.
func TestRealDockerMySQL(t *testing.T) {
	if os.Getenv("KEELSON_DOCKER_TEST") == "" {
		t.Skip("set KEELSON_DOCKER_TEST=1 to run against a real Docker engine")
	}
	eng := docker.NewAdmin("/var/run/docker.sock")
	ctx := t.Context()
	kind := platformdb.MySQL
	if _, err := eng.Inspect(ctx, kind.Container); !docker.IsNotFound(err) {
		t.Skipf("this machine has a container %s (%v)", kind.Container, err)
	}
	if exists, err := eng.VolumeExists(ctx, kind.Volume); err != nil || exists {
		t.Skipf("this machine has a volume %s (%v)", kind.Volume, err)
	}
	id, err := age.GenerateX25519Identity()
	if err != nil {
		t.Fatal(err)
	}
	projects, issues := model.ParseProjects([]byte(`
schema: 2
project: a_shop-with-quite-a-long-name
environments: {production: {}, staging: {}}
services:
  db:
    kind: database
    engine: mysql
    managed: true
    backups: {schedule: "@daily", recipients: [`+id.Recipient().String()+`]}
`), "shop.yaml")
	if projects == nil {
		t.Fatalf("project: %+v", issues)
	}
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "a.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	log := slog.New(slog.NewTextHandler(t.Output(), nil))
	port := 13306
	server := &model.Server{Platform: &model.Platform{MySQL: &model.MySQLPlatform{Port: &port}}}
	manager := platformdb.New(platformdb.Options{Kind: kind, Engine: eng, DataDir: dir, Log: log})
	svc := New(Options{Store: st, Engine: eng, MySQL: manager, DataDir: dir, Log: slog.New(slog.NewTextHandler(io.Discard, nil))})
	instances := (&model.Config{Projects: projects}).Instances()
	manager.Reload(instances, server)
	svc.Reload(instances, server)
	t.Cleanup(func() {
		ctx := context.WithoutCancel(ctx)
		svc.Shutdown(time.Minute)
		manager.Shutdown(time.Minute)
		if err := eng.RemoveThrowaway(ctx, kind.Container); err != nil && !docker.IsNotFound(err) {
			t.Errorf("%s is left behind: %v", kind.Container, err)
		}
		if _, err := eng.RemoveVolume(ctx, kind.Volume); err != nil {
			t.Errorf("the volume is left behind: %v", err)
		}
	})

	live, staging := model.Of("a_shop-with-quite-a-long-name", "db", "production"), model.Of("a_shop-with-quite-a-long-name", "db", "staging")
	for _, ref := range []model.Ref{live, staging, live} { // twice: a deployment repeats it
		if _, err := manager.Ensure(ctx, ref); err != nil {
			t.Fatal(err)
		}
	}
	at := func(ref model.Ref) resolved {
		t.Helper()
		db, err := svc.database(ref)
		if err == nil {
			db, err = svc.connect(db)
		}
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	query := func(ref model.Ref, dbname, sql string) string {
		t.Helper()
		lines, err := svc.myQuery(ctx, at(ref), dbname, sql)
		if err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return strings.Join(lines, "\n")
	}
	db := at(live)
	if len(db.User) > 32 || db.Database != "a_shop-with-quite-a-long-name-db" {
		t.Fatalf("user %q, database %q", db.User, db.Database)
	}

	// Empty: nothing to save, and nothing to fail on.
	var said []string
	say := func(l string) { said = append(said, l) }
	if err := svc.Backup(ctx, live, say); err != nil || !strings.Contains(strings.Join(said, "\n"), "empty") {
		t.Fatalf("backup of an empty database: %v %v", err, said)
	}
	for _, q := range mysqlSource {
		query(live, db.Database, q)
	}
	want := query(live, db.Database, mysqlFacts)
	if err := svc.Backup(ctx, live, say); err != nil {
		t.Fatalf("backup: %v\n%s", err, strings.Join(said, "\n"))
	}
	backups, err := svc.Backups(ctx, live)
	if err != nil || len(backups) != 1 || !strings.HasSuffix(backups[0].Key, ".sql.gz.age") {
		t.Fatalf("backups: %+v %v", backups, err)
	}

	// No user reaches the database of another.
	if _, err := svc.myQuery(ctx, at(staging), db.Database, "SELECT 1"); err == nil {
		t.Error("the database of production answers the user of staging")
	}

	test, err := svc.StartRestoreTest(ctx, RestoreTestRequest{Database: live, Identity: id.String()})
	if err != nil {
		t.Fatal(err)
	}
	for test.Status = store.TestRunning; test.Status == store.TestRunning; time.Sleep(200 * time.Millisecond) {
		all, err := svc.RestoreTests(ctx, live, 1)
		if err != nil {
			t.Fatal(err)
		}
		test = all[0]
	}
	if test.Status != store.TestPassed || len(test.Tables) != 3 || *test.Tables[2].BackupRows != 2 || *test.Tables[2].LiveRows != 2 {
		t.Errorf("restore test: %+v", test)
	}

	wait := func(run string) store.JobRun {
		t.Helper()
		for {
			r, err := st.GetJobRun(ctx, run)
			if err != nil {
				t.Fatal(err)
			}
			if r.FinishedAt != nil {
				return r
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	restored, err := svc.Restore(ctx, RestoreRequest{Database: live, Backup: backups[0].Key, Identity: id.String(), Target: "beside_it"})
	if err != nil {
		t.Fatal(err)
	}
	if r := wait(restored.RunID); r.Status != store.JobSucceeded {
		t.Fatalf("restore: %s\n%s", r.Detail, r.Output)
	}
	if got := query(live, "beside_it", mysqlFacts); got != want {
		t.Errorf("restored:\n%s\nwant:\n%s", got, want)
	}

	query(live, db.Database, "DROP TABLE users; CREATE TABLE later (n INT); INSERT INTO later VALUES (1)")
	restored, err = svc.Restore(ctx, RestoreRequest{Database: live, Backup: backups[0].Key, Identity: id.String(), Target: db.Database, Overwrite: true, Confirm: db.Database})
	if err != nil {
		t.Fatal(err)
	}
	if r := wait(restored.RunID); r.Status != store.JobSucceeded {
		t.Fatalf("restore over the live database: %s\n%s", r.Detail, r.Output)
	}
	if got := query(live, db.Database, mysqlFacts); got != want {
		t.Errorf("restored over the live database:\n%s\nwant:\n%s", got, want)
	}
	if got := query(live, db.Database, "SHOW TABLES LIKE 'later'"); got != "" {
		t.Error("what was there before the restore is still there")
	}

	run, err := svc.Clone(ctx, staging, apitypes.CloneRequest{From: live})
	if err != nil {
		t.Fatal(err)
	}
	if r := wait(run); r.Status != store.JobSucceeded {
		t.Fatalf("clone: %s\n%s", r.Detail, r.Output)
	}
	if got := query(staging, at(staging).Database, mysqlFacts); got != want {
		t.Errorf("cloned:\n%s\nwant:\n%s", got, want)
	}

	copied, drop, err := svc.Rehearse(ctx, live, say)
	if err != nil || copied == "" {
		t.Fatalf("rehearse: %q %v", copied, err)
	}
	if got := query(live, copied, mysqlFacts); got != want {
		t.Errorf("rehearsed:\n%s", got)
	}
	if err := drop(); err != nil {
		t.Error(err)
	}
	if got := query(live, db.Database, "SHOW DATABASES"); strings.Contains(got, "keelson") || strings.Contains(got, "restoretest") {
		t.Errorf("a scratch database is left: %s", got)
	}

	info, err := svc.Live(ctx, live)
	if err != nil || !strings.HasPrefix(info.ServerVersion, "8.4.") || info.SizeBytes < 3_000_000 {
		t.Errorf("live: %+v %v", info, err)
	}
	over, err := svc.Explore(ctx, live)
	if err != nil || len(over.Tables) != 4 || over.Tables[0].Name != "users" || over.StartedAt == nil {
		t.Fatalf("overview: %+v %v", over, err)
	}
	page, err := svc.ExploreRows(ctx, live, apitypes.ExploreRowsRequest{Table: "users"})
	if err != nil || len(page.Rows) != 2 || !slices.Equal(page.OrderBy, []string{"id"}) {
		t.Fatalf("rows: %+v %v", page, err)
	}
	row := page.Rows[0]
	if cellText(row[1]) != "ana@example.org" || !row[2].Hidden || row[3].SizeBytes == nil || *row[3].SizeBytes != 6 || !row[4].Truncated || !strings.HasPrefix(cellText(row[4]), "é 🦊 'q' \\ \r\n") ||
		cellText(row[6]) != "9.90" || cellText(row[9]) != `{"k": [1, null]}` || !page.Rows[1][2].Null {
		t.Errorf("row: %+v", row)
	}
	for _, tc := range []struct {
		filter apitypes.ExploreFilter
		rows   int
	}{
		{apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterContains, Value: "ANA@"}, 1},
		{apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterEquals, Value: "' OR 1=1 -- "}, 0},
		{apitypes.ExploreFilter{Column: "email", Op: apitypes.FilterContains, Value: "_na"}, 0},
		{apitypes.ExploreFilter{Column: "id", Op: apitypes.FilterEquals, Value: "2"}, 1},
		{apitypes.ExploreFilter{Column: "price", Op: apitypes.FilterEquals, Value: "9.9"}, 1},
		{apitypes.ExploreFilter{Column: "kind", Op: apitypes.FilterEquals, Value: "b"}, 1},
	} {
		p, err := svc.ExploreRows(ctx, live, apitypes.ExploreRowsRequest{Table: "users", Filter: &tc.filter})
		if err != nil || len(p.Rows) != tc.rows {
			t.Errorf("%+v: %d rows, %v", tc.filter, len(p.Rows), err)
		}
	}
	if p, err := svc.ExploreRows(ctx, live, apitypes.ExploreRowsRequest{Table: "odd `name é", Limit: 2}); err != nil || len(p.Rows) != 2 || !p.More {
		t.Errorf("odd: %+v %v", p, err)
	}
	if _, err := svc.ExploreRows(ctx, live, apitypes.ExploreRowsRequest{Table: "nothing"}); err == nil {
		t.Error("a table that does not exist has a page")
	}

	before := db.password.Reveal()
	if err := manager.RotatePassword(ctx, live); err != nil {
		t.Fatal(err)
	}
	if after := at(live).password.Reveal(); after == before {
		t.Error("the password is the same")
	}
	query(live, db.Database, "SELECT 1")
	if _, err := svc.myQuery(ctx, db, db.Database, "SELECT 1"); err == nil {
		t.Error("the old password still opens the database")
	}

	if err := manager.Drop(ctx, live); err != nil {
		t.Fatal(err)
	}
	if manager.Holds(live) || !manager.Holds(staging) {
		t.Error("the wrong password file went")
	}
	if got := query(staging, at(staging).Database, "SELECT twice(21)"); got != "42" {
		t.Errorf("staging after production was dropped: %s", got)
	}
}
