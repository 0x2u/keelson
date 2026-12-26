package model

import (
	"maps"
	"strings"
	"testing"
)

func TestAManagedMySQL(t *testing.T) {
	doc := func(db, uses string) string {
		return "schema: 2\nproject: shop\nenvironments:\n  production: {}\n  previews: {from: production, per: pull_request, ttl: 72h, max: 5}\nservices:\n  db: {kind: database, engine: mysql" + db + "}\n  web: {kind: container, image: ghcr.io/x/web, uses: [" + uses + "]}\n"
	}
	const url = "{database: db, env: DATABASE_URL}"
	for name, tc := range map[string]struct{ doc, want string }{
		"its URL":                 {doc(", managed: true", url), ""},
		"its parts":               {doc(", managed: true", "{database: db, env: {host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASSWORD, database: DB_NAME}}"), ""},
		"its URL and its parts":   {doc(", managed: true", url+", {database: db, env: {database: DB_NAME}}"), ""},
		"backups":                 {doc(`, managed: true, backups: {schedule: "@daily"}`, url), ""},
		"a part it does not have": {doc(", managed: true", "{database: db, env: {address: DB}}"), "url, host, port, user, password, database, dsn"},
		"the driver of its URL":   {doc(", managed: true", "{database: db, env: DATABASE_URL, scheme: mysql+pymysql}"), ""},
		"the scheme of nothing":   {doc(", managed: true", "{database: db, env: DATABASE_URL, scheme: https}"), "mysql+pymysql"},
		"no variable":             {doc(", managed: true", "{database: db}"), "DB_HOST"},
		"a variable given twice":  {doc(", managed: true", url+", {database: db, env: {url: DATABASE_URL}}"), "DATABASE_URL"},
		"on another server":       {doc(", host: db.example.com", url), "not supported yet"},
		"a version":               {doc(", managed: true, version: 8", url), "no other key"},
	} {
		t.Run(name, func(t *testing.T) {
			_, is := ParseProjects([]byte(tc.doc), "p.yaml")
			var all []string
			for _, i := range is {
				if i.Severity == SeverityError {
					all = append(all, i.Message)
				}
			}
			got := strings.Join(all, "\n")
			if (tc.want == "") != (got == "") || !strings.Contains(got, tc.want) {
				t.Errorf("%q, want %q", got, tc.want)
			}
		})
	}

	ps, _ := ParseProjects([]byte(doc(", managed: true", "{database: db, env: {host: DB_HOST, database: DB_NAME}, scheme: mysql+pymysql}")), "p.yaml")
	env, err := ps[0].Instantiate("previews", 7)
	if err != nil {
		t.Fatal(err)
	}
	uses := env.Services["web"].Common().Uses
	dbs := (&Config{Projects: ps}).PreviewDatabases()
	if len(dbs) != 1 || dbs[0].Ref != Of("shop", "db", "previews") || len(uses) != 1 || uses[0].Scheme != "mysql+pymysql" || !maps.Equal(uses[0].AddressVariables(), map[string]string{"host": "DB_HOST", "database": "DB_NAME"}) {
		t.Errorf("a preview has a database of its own: %+v %+v", dbs, uses)
	}
}

func TestThePartsOfTheAddressOfADatabase(t *testing.T) {
	got, err := DatabaseAddress("mysql://shop-db:p%40ss%2F@keelson-mysql:3306/shop-db")
	want := map[string]string{"url": "mysql://shop-db:p%40ss%2F@keelson-mysql:3306/shop-db", "host": "keelson-mysql", "port": "3306", "user": "shop-db", "password": "p@ss/", "database": "shop-db", "dsn": "shop-db:p@ss/@tcp(keelson-mysql:3306)/shop-db?parseTime=true"}
	if err != nil || !maps.Equal(got, want) {
		t.Errorf("%v %v", got, err)
	}
	if got, err = DatabaseAddress("postgresql://u:it's@h:5432/shop"); err != nil || got["dsn"] != `host=h port=5432 user='u' password='it\'s' dbname='shop'` {
		t.Errorf("%v %v", got, err)
	}
	use := Use{Database: "db", Env: UseEnv{Map: map[string]string{"url": "A", "host": "B"}}, Scheme: "postgresql+asyncpg"}
	if v := use.Values(got); v["A"] != "postgresql+asyncpg://u:it's@h:5432/shop" || v["B"] != "h" {
		t.Errorf("%v", v)
	}
	if _, err := DatabaseAddress("mysql://u:s3cret@h:port/x"); err == nil || strings.Contains(err.Error(), "s3cret") {
		t.Errorf("%v", err)
	}
}
