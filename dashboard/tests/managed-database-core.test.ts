import { describe, expect, it } from "vitest";
import { databaseEnv, databaseOps, databaseScheme, databaseUsers, likelyDatabaseUsers, runsMysql, wantsEngine, withoutMysql } from "@/lib/managed-database-core";
import { renderProject } from "@/lib/project-file-core";
import { newServiceDraft, newServiceValue } from "@/lib/service-edit-core";
import { detectStack, type ServiceDraft } from "@/lib/stack-detect-core";

const detect = (texts: Record<string, string>) => detectStack({ files: Object.keys(texts), texts });
const pkg = (...deps: string[]) => JSON.stringify({ scripts: { start: "node server.js" }, dependencies: Object.fromEntries(["express", ...deps].map((d) => [d, "1"])) });
const file = (services: ServiceDraft[]) => renderProject({ project: "shop", privateNetwork: true, branch: "main", trigger: { kind: "auto" }, services, hosts: {}, connections: {}, backup: { recipients: ["age1x"], destinations: [] } });

describe("the database a program is written for", () => {
  it("is known by its client, in each language", () => {
    const node = (d: string) => wantsEngine("mysql", { node: new Set([d]), python: "", go: undefined }, undefined);
    expect([node("mysql2"), node("mariadb"), node("pg"), node("mysql2-date")]).toEqual([true, true, false, false]);
    const python = (m: string) => wantsEngine("mysql", { node: undefined, python: m, go: undefined }, undefined);
    expect([python("PyMySQL==1.1"), python('dependencies = ["mysqlclient>=2"]'), python("psycopg2-binary")]).toEqual([true, true, false]);
    const go = (m: string) => wantsEngine("mysql", { node: undefined, python: "", go: m }, undefined);
    expect([go("require github.com/go-sql-driver/mysql v1.8.1"), go("\tgorm.io/driver/mysql v1.5.7"), go("\tgithub.com/go-sql-driver/mysql v1.8.1 // indirect")]).toEqual([true, true, false]);
    expect(wantsEngine("mysql", { node: undefined, python: "", go: undefined }, 'datasource db {\n  provider = "mysql"\n}')).toBe(true);
  });

  it.each<[string, Record<string, string>, string]>([
    ["the schema of Prisma", { "package.json": pkg("pg", "mysql2"), "prisma/schema.prisma": 'datasource db {\n  provider = "mysql"\n  url = env("DATABASE_URL")\n}' }, "mysql"],
    ["the example file", { "package.json": pkg("pg", "mysql2"), ".env.example": "DB_CONNECTION=mysql\nDB_HOST=localhost" }, "mysql"],
    ["nothing", { "package.json": pkg("pg", "mysql2") }, "postgres"],
  ])("is, with the clients of two, the one said by %s", (_, texts, engine) => {
    expect(detect(texts).services.find((s) => s.kind === "database")?.engine).toBe(engine);
  });
});

describe("the variables of its address", () => {
  it.each<["postgres" | "mysql", string[], string | undefined, unknown[]]>([
    ["mysql", ["connect()"], undefined, []],
    ["mysql", ["createPool(process.env.DATABASE_URL)"], undefined, ["DATABASE_URL"]],
    ["mysql", ["createPool({ host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME })"], undefined, [{ host: "DB_HOST", user: "DB_USER", password: "DB_PASSWORD", database: "DB_NAME" }]],
    ["mysql", ["const {\n  MYSQL_HOST: HOST,\n  MYSQL_HOST_FILE: HOST_FILE,\n  MYSQL_USER: USER,\n  MYSQL_PASSWORD,\n  MYSQL_DB: DB = 'x',\n} = process.env;"], undefined, [{ host: "MYSQL_HOST", user: "MYSQL_USER", password: "MYSQL_PASSWORD", database: "MYSQL_DB" }]],
    ["mysql", [], "DB_HOST=127.0.0.1\nDB_PORT=3306\nDB_DATABASE=laravel\nDB_USERNAME=root\nDB_PASSWORD=\nREDIS_HOST=x\nMONGODB_HOST=y", [{ host: "DB_HOST", port: "DB_PORT", user: "DB_USERNAME", password: "DB_PASSWORD", database: "DB_DATABASE" }]],
    ["mysql", [`os.getenv("MYSQL_HOST"), os.environ["MYSQL_DB"]`], "MYSQL_ROOT_PASSWORD=x", [{ host: "MYSQL_HOST", database: "MYSQL_DB" }]],
    ["mysql", [], "STORE=mysql://root@localhost/shop\nTEST_DATABASE_URL=mysql://root@localhost/test", ["STORE"]],
    ["postgres", ["process.env.PGHOST, process.env.PGUSER, process.env.PGPASSWORD, process.env.PGDATABASE"], undefined, [{ host: "PGHOST", user: "PGUSER", password: "PGPASSWORD", database: "PGDATABASE" }]],
    ["postgres", [`env("POSTGRES_PRISMA_URL") env("DIRECT_URL") env("SHADOW_DATABASE_URL")`], undefined, ["DIRECT_URL", "POSTGRES_PRISMA_URL"]],
  ])("for %s in %j and %j", (engine, sources, example, env) => {
    expect(databaseEnv(engine, sources, example)).toEqual(env);
  });

  it("says which driver SQLAlchemy takes, when it is not the one of the engine", () => {
    expect(databaseScheme("mysql", "sqlalchemy\npymysql", undefined)).toBe("mysql+pymysql");
    expect(databaseScheme("postgres", "sqlmodel\nasyncpg", undefined)).toBe("postgresql+asyncpg");
    expect(databaseScheme("mysql", "sqlalchemy\nmysqlclient\npymysql", undefined)).toBeUndefined();
    expect(databaseScheme("postgres", "asyncpg", undefined)).toBeUndefined();
    expect(databaseScheme("mysql", "", "DATABASE_URL=mysql+aiomysql://a:b@localhost/x")).toBe("mysql+aiomysql");
  });
});

describe("a managed MySQL for a new project", () => {
  const texts = { "package.json": pkg("mysql2"), "server.js": "app.listen(3000); createPool({ host: process.env.DB_HOST, password: process.env.DB_PASSWORD })", ".env.example": "DB_HOST=localhost\nDB_PASSWORD=\nMYSQL_ROOT_PASSWORD=\nAPI_KEY=\n" };

  it("is written with its backups and the address in the variables the code reads, which are no longer asked for", () => {
    const text = file(detect(texts).services);
    expect(text).toContain('  db:\n    kind: database\n    engine: mysql\n    managed: true\n    backups: {schedule: "0 3 * * *", keep: 14, recipients: [age1x]}');
    expect(text).toContain("{database: db, env: {host: DB_HOST, password: DB_PASSWORD}}");
    expect(text).toContain("    secrets: [API_KEY]");
  });

  it("is left out for an agent without MySQL, which refuses the parts of an address too", () => {
    const old = file(withoutMysql(detect(texts).services));
    expect(old).not.toContain("mysql");
    const pg = withoutMysql(detect({ ...texts, "package.json": pkg("pg") }).services);
    expect(file(pg)).toContain("engine: postgres");
    expect(file(pg)).toContain("{database: db, env: DATABASE_URL}");
    expect(runsMysql([{ family: "engine", name: "mysql", state: "I", summary: "" }])).toBe(true);
    expect(runsMysql([{ family: "engine", name: "mysql", state: "R", summary: "" }])).toBe(false);
  });

  it("says when the code names no variable", () => {
    const d = detect({ "package.json": pkg("mysql2"), "server.js": "app.listen(3000); createPool({ host: 'localhost' })" });
    expect(d.notes.join()).toContain("not localhost");
    expect(file(d.services)).toContain("{database: db, env: DATABASE_URL}");
  });

  it("gives Go the form its driver opens, and the URL to a program that reads one", () => {
    const go = { "go.mod": "module shop\n\ngo 1.23\n\nrequire github.com/go-sql-driver/mysql v1.8.1\n", "main.go": 'package main\n\nfunc main() { sql.Open("mysql", os.Getenv("MYSQL_DSN")); http.ListenAndServe(":8080", nil) }' };
    expect(file(detect(go).services)).toContain("{database: db, env: {dsn: MYSQL_DSN}}");
    expect(file(detect({ ...go, ".env.example": "MYSQL_DSN=mysql://root@localhost/shop" }).services)).toContain("{database: db, env: MYSQL_DSN}");
  });

  it("takes the place of the one of a compose file, whose variables name what a service reads", () => {
    const compose = "services:\n  wordpress:\n    image: wordpress:6\n    ports: ['8080:80']\n    environment:\n      WORDPRESS_DB_HOST: maria\n      WORDPRESS_DB_USER: wp\n      WORDPRESS_DB_PASSWORD: wp\n      WORDPRESS_DB_NAME: wp\n  maria:\n    image: mariadb:11\n    environment:\n      - MYSQL_ROOT_PASSWORD=x\n    volumes:\n      - db:/var/lib/mysql\n";
    const d = detect({ "docker-compose.yml": compose });
    expect(d.services.map((s) => [s.name, s.kind, s.engine])).toEqual([
      ["wordpress", "container", undefined],
      ["db", "database", "mysql"],
    ]);
    expect(file(d.services)).toContain("{database: db, env: {host: WORDPRESS_DB_HOST, user: WORDPRESS_DB_USER, password: WORDPRESS_DB_PASSWORD, database: WORDPRESS_DB_NAME}}");
  });

  it("goes, with two databases in the compose file, to the service whose variables name it", () => {
    const d = detect({ "docker-compose.yml": "services:\n  a:\n    image: x/a:1\n    environment:\n      DATABASE_URL: postgres://u:p@pg:5432/a\n  b:\n    image: x/b:1\n    environment:\n      - DB_HOST=my\n  pg:\n    image: postgres:16\n  my:\n    image: mysql:8\n" });
    expect(d.services.map((s) => [s.name, s.engine ?? s.usesDatabase, s.databaseEnv])).toEqual([
      ["a", ["db"], undefined],
      ["b", ["my"], [{ host: "DB_HOST" }]],
      ["db", "postgres", undefined],
      ["my", "mysql", undefined],
    ]);
  });
});

describe("a managed database added to a project", () => {
  const doc = { project: "shop", services: { web: { kind: "container", build: { preset: "node" }, uses: [{ connection: "smtp/main" }] }, api: { kind: "container", image: "x", uses: [{ database: "old", env: { url: "DATABASE_URL" } }] }, old: { kind: "database", engine: "postgres", managed: true } } };

  it("is written with its engine and given to the services ticked", () => {
    expect(databaseUsers(doc)).toEqual(["web"]);
    expect(likelyDatabaseUsers(doc)).toEqual(["web"]);
    const parts = { services: { web: { ...doc.services.web, uses: [{ database: "db", env: { host: "DB_HOST" } }] } } };
    expect([databaseUsers(parts), likelyDatabaseUsers(parts)]).toEqual([["web"], []]);
    const value = newServiceValue({ ...newServiceDraft(), kind: "database", engine: "mysql-managed" });
    expect(value).toEqual({ kind: "database", engine: "mysql", managed: true, backups: { schedule: "0 3 * * *" } });
    expect(databaseOps(doc, "db", value, ["web"])).toEqual([
      { op: "set", path: ["services", "db"], value },
      { op: "set", path: ["services", "web", "uses"], value: [{ connection: "smtp/main" }, { database: "db", env: "DATABASE_URL" }] },
    ]);
  });
});
