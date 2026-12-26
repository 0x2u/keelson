import type { Capability, Op } from "@/contract/types";
import { likelyUsers, usesOps, usersWithout, variablesRead, type AddressEnv } from "@/lib/given-address-core";
import type { ServiceDraft } from "@/lib/stack-detect-core";
import { isMap } from "@/lib/stage-edit-core";
import { pythonDepends } from "@/lib/stack-source-core";

// The databases the platform runs: which one a program is written for, and in which variables it looks for its address. Pure.

export type ManagedEngine = "postgres" | "mysql";
export const ENGINE_NAMES: Record<ManagedEngine, string> = { postgres: "PostgreSQL", mysql: "MySQL" };
export const DATABASE_VARIABLE = "DATABASE_URL";

/** Whether the agent runs a MySQL. The same agents give a service the parts of the address of a database. */
export const runsMysql = (capabilities: readonly Capability[]): boolean => capabilities.some((c) => c.family === "engine" && c.name === "mysql" && c.state === "I");

/** What a directory depends on: its package.json, its Python manifests, its go.mod. */
export interface Dependencies {
  node: ReadonlySet<string> | undefined;
  python: string;
  go: string | undefined;
  /** The engine a PHP project asks for, as lib/php-app-core.ts tells it. */
  php?: ManagedEngine;
}

const CLIENTS: Record<ManagedEngine, { node: string[]; python: string[]; go: RegExp; prisma: RegExp }> = {
  postgres: {
    node: ["pg", "postgres", "@neondatabase/serverless", "pg-promise", "slonik"],
    python: ["psycopg", "psycopg2", "psycopg2-binary", "asyncpg", "pg8000"],
    go: /^\s*(?:require\s+)?(?:github\.com\/(?:lib\/pq|jackc\/pgx(?:\/v\d+)?)|gorm\.io\/driver\/postgres)\s(?!.*\/\/ indirect)/m,
    prisma: /provider\s*=\s*"postgresql"/,
  },
  mysql: {
    node: ["mysql2", "mysql", "mariadb", "promise-mysql", "serverless-mysql"],
    python: ["mysqlclient", "pymysql", "mysql-connector-python", "aiomysql", "asyncmy", "mariadb"],
    go: /^\s*(?:require\s+)?(?:github\.com\/go-sql-driver\/mysql|gorm\.io\/driver\/mysql)\s(?!.*\/\/ indirect)/m,
    prisma: /provider\s*=\s*"mysql"/,
  },
};

/** Whether a directory depends on a client of the engine, or has a Prisma schema for it. */
export function wantsEngine(engine: ManagedEngine, d: Dependencies, prisma: string | undefined): boolean {
  const c = CLIENTS[engine];
  return d.php === engine || c.node.some((n) => d.node?.has(n)) || c.python.some((p) => pythonDepends(d.python, p)) || (d.go !== undefined && c.go.test(d.go)) || c.prisma.test(prisma ?? "");
}

const WORDS: Record<ManagedEngine, string> = { postgres: "POSTGRES(?:QL)?|PG(?:SQL)?", mysql: "MYSQL|MARIADB|JAWSDB|CLEARDB_DATABASE" };
/** The databases of something else, and those of a test. */
const OTHERS: Record<ManagedEngine, RegExp> = { postgres: /MONGO|REDIS|INFLUX|COUCH|SQLITE|TEST|SHADOW|MYSQL|MARIADB/, mysql: /MONGO|REDIS|INFLUX|COUCH|SQLITE|TEST|SHADOW|POSTGRES|PG|ROOT/ };
const PARTS = { port: ["PORT"], user: ["USER", "USERNAME"], password: ["PASSWORD", "PASS", "PASSWD", "PWD"], database: ["NAME", "DATABASE", "DB", "DBNAME", "SCHEMA"] };

/**
 * The variables in which a program looks for its database, as `uses` writes them. Empty when neither its source nor its example
 * file names one. `dsn`: what a URL variable is called for holds the form Go reads, which is no URL.
 */
export function databaseEnv(engine: ManagedEngine, sources: readonly string[], example: string | undefined, dsn = false): AddressEnv[] {
  const names = variablesRead(sources, example);
  const ours = [...names.keys()].filter((n) => !OTHERS[engine].test(n)).sort();
  const word = `(?:DB|DATABASE|SQL|${WORDS[engine]})`;
  const url = new RegExp(`^\\w*${word}\\w*_(?:URL|URI|DSN|CONNECTION_STRING)$|^\\w*(?:DATABASE|DB)URL$|^DIRECT_URL$`);
  const isUrl = (n: string) => url.test(n) || new RegExp(engine === "mysql" ? "^(?:mysql|mariadb)(?:\\+\\w+)?://" : "^postgres(?:ql)?(?:\\+\\w+)?://").test(names.get(n)!);
  const out: AddressEnv[] = ours.filter(isUrl).map((n) => (dsn ? { dsn: n } : n));
  const host = new RegExp(`^(\\w*${word}_?)(?:HOST|HOSTNAME|SERVER)$`);
  for (const name of ours) {
    const prefix = host.exec(name)?.[1];
    if (prefix === undefined) continue;
    const env: Record<string, string> = { host: name };
    for (const [part, ends] of Object.entries(PARTS)) {
      const found = ends.map((end) => prefix + end).find((n) => names.has(n));
      if (found !== undefined) env[part] = found;
    }
    out.push(env);
  }
  return out;
}

/** The variables a use sets. */
export const variablesOf = (env: readonly AddressEnv[]): string[] => env.flatMap((e) => (typeof e === "string" ? [e] : Object.values(e)));

/**
 * The scheme SQLAlchemy finds its driver by, when it is not the one it takes for the engine by itself: that of the example file,
 * else that of the driver the program depends on.
 */
export function databaseScheme(engine: ManagedEngine, python: string, example: string | undefined): string | undefined {
  const written = new RegExp(engine === "mysql" ? "=\\s*[\"']?((?:mysql|mariadb)\\+\\w+)://" : "=\\s*[\"']?(postgresql\\+\\w+)://", "m").exec(example ?? "")?.[1];
  if (written !== undefined) return written;
  const has = (d: string) => pythonDepends(python, d);
  if (!["sqlalchemy", "flask-sqlalchemy", "sqlmodel", "databases", "alembic"].some(has)) return undefined;
  const drivers: [string, string][] =
    engine === "mysql"
      ? [["mysqlclient", ""], ["pymysql", "mysql+pymysql"], ["aiomysql", "mysql+aiomysql"], ["asyncmy", "mysql+asyncmy"], ["mysql-connector-python", "mysql+mysqlconnector"]]
      : [["psycopg2", ""], ["psycopg2-binary", ""], ["psycopg", "postgresql+psycopg"], ["asyncpg", "postgresql+asyncpg"], ["pg8000", "postgresql+pg8000"]];
  return drivers.find(([d]) => has(d))?.[1] || undefined;
}

/** A managed database of a new project. */
export const databaseDraft = (name: string, engine: ManagedEngine, why: string): ServiceDraft => ({
  name,
  kind: "database",
  stack: "database",
  why,
  dir: "",
  engine,
  managed: true,
  backups: { schedule: "0 3 * * *", keep: 14 },
  needs: [],
  secrets: [],
  routed: false,
});

/** The services without what an older agent refuses: a MySQL, and an address given in parts. */
export const withoutMysql = (services: readonly ServiceDraft[]): ServiceDraft[] =>
  services
    .filter((s) => s.engine !== "mysql")
    .map((s) => (s.databaseEnv || s.databaseScheme ? { ...s, databaseEnv: s.databaseEnv?.filter((e) => typeof e === "string"), databaseScheme: undefined } : s))
    .map((s) => (s.databaseEnv?.length === 0 ? { ...s, databaseEnv: undefined } : s));

// ---- In a project that exists -------------------------------------------------------------------------------------------

/** The services a new managed database can be given to: those that run a program and have no DATABASE_URL yet. */
export const databaseUsers = (doc: unknown): string[] => usersWithout(doc, DATABASE_VARIABLE);

/** Those of them a new database is proposed for: they have none, under any name. */
export function likelyDatabaseUsers(doc: unknown): string[] {
  const services = isMap(doc) && isMap(doc.services) ? doc.services : {};
  const hasOne = (name: string) => {
    const s = services[name];
    return isMap(s) && Array.isArray(s.uses) && s.uses.some((u) => isMap(u) && typeof u.database === "string");
  };
  return likelyUsers(
    doc,
    databaseUsers(doc).filter((u) => !hasOne(u)),
  );
}

/** The edits that add a managed database called `name`, as `value`, and give its URL to `users`. */
export const databaseOps = (doc: unknown, name: string, value: Record<string, unknown>, users: readonly string[]): Op[] => [
  { op: "set", path: ["services", name], value },
  ...usesOps(doc, users, { database: name, env: DATABASE_VARIABLE }),
];
