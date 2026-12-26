package platformdb

import (
	"strings"
	"testing"

	"github.com/0x2u/keelson/agent/internal/model"
)

func TestTheMySQLUserOfADatabaseFitsWhatMySQLTakes(t *testing.T) {
	if got := mysqlUser("shop-db"); got != "shop-db" {
		t.Errorf("a short name is the database's: %q", got)
	}
	long := "a-project-with-quite-a-long-name-db"
	a, b := mysqlUser(long), mysqlUser(long+"-staging")
	if len(a) != maxMySQLUserLen || len(b) != maxMySQLUserLen || a == b || !strings.HasPrefix(a, "a-project-with-quite-a-") {
		t.Errorf("%q %q", a, b)
	}
}

// The hash is the one MySQL documents for the password "password".
func TestTheMySQLPasswordTravelsAsItsHash(t *testing.T) {
	const want = "*2470C0C06DEE42FD1618BB99005ADCA2EC9D1E19"
	if got := nativeHash("password"); got != want {
		t.Errorf("%s", got)
	}
	m := &Manager{kind: MySQL}
	if got := m.scrub("near '" + want + "' at line 1"); strings.Contains(got, want) {
		t.Errorf("the hash is in a message: %s", got)
	}
}

// _ stands for any character in the name GRANT takes: unescaped, a user would reach the databases of others.
func TestAMySQLGrantNamesOneDatabase(t *testing.T) {
	if got := schemaPattern("my_shop-db"); got != "`my\\_shop-db`" {
		t.Errorf("%s", got)
	}
}

func TestEachServerHoldsTheDatabasesOfItsEngine(t *testing.T) {
	db := func(service, engine string) model.Instance {
		return databaseInstance(model.Of("shop", service, "production"), &model.Database{Engine: engine, Managed: true})
	}
	instances := []model.Instance{db("pg", "postgres"), db("my", "mysql")}
	for _, tc := range []struct {
		kind        *Kind
		mine, other string
	}{{PostgreSQL, "pg", "my"}, {MySQL, "my", "pg"}} {
		m := New(Options{Kind: tc.kind, Engine: &fakeEngine{}, DataDir: t.TempDir()})
		m.Reload(instances, nil)
		if !m.Manages(model.Of("shop", tc.mine, "production")) || m.Manages(model.Of("shop", tc.other, "production")) {
			t.Errorf("%s holds the wrong databases", tc.kind.Name)
		}
	}
}
