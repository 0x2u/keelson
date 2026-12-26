import type { ManagedEngine } from "@/lib/managed-database-core";
import type { SourceDir } from "@/lib/stack-source-core";

// What a PHP project is and how it runs: Laravel, Symfony, or pages served as they are. Told from composer.json, from the
// example file and from a few files the frameworks always have. Pure, and a guess the operator can correct.

export interface PhpApp {
  stack: "laravel" | "symfony" | "php";
  /** The PHP it asks for, undefined when the one of the preset (DefaultPresetPHP in the agent) does. */
  version?: string;
  /** The database server it wants. */
  engine?: ManagedEngine;
  /** It wants a Redis. */
  redis: boolean;
  /** The page that tells it is up, null when none is known to answer. */
  health: string | null;
  /** The command that prepares the database before a new version. */
  migrate?: string[];
  /** The command that starts it, when it does something before it serves. */
  start?: string;
  env: Record<string, string>;
  /** What it writes and a deployment must not erase. */
  kept: string[];
  /** What runs next to the pages, from the same code. */
  workers: { name: string; start: string; why: string }[];
  secrets: string[];
  notes: string[];
}

/** The folders the first page may be in, as the agent looks for them (build/preset_php.go). */
const PAGES = ["", "public/", "web/", "webroot/", "public_html/", "htdocs/", "www/"];

/** Whether a directory is a PHP application, from the files it has: a composer.json alone may be a library. */
export const isPhp = (files: ReadonlySet<string>): boolean => files.has("artisan") || files.has("symfony.lock") || (PAGES.some((p) => files.has(`${p}index.php`)) && !["go.mod", "requirements.txt", "pyproject.toml", "Pipfile"].some((m) => files.has(m)));

const NOT_READ = /(?:^|\/)(?:\.[^/]*|tests?|docs?|vendor|node_modules|wp-\w+|assets|cache)\//;
/** Names of the files of a PHP project that open its database or receive files. */
const TELLS = /(?:^|\/)(?:index|config|configuration|settings|bootstrap|init|db|database|connect|connection|connexion|conn|pdo|upload\w*|functions?|app)(?:[-_.]\w+)?\.php$/i;

/** The files of source worth reading. */
export function phpFiles(files: readonly string[]): string[] {
  if (files.includes("artisan")) return ["bootstrap/app.php", "routes/console.php", "app/Console/Kernel.php"].filter((f) => files.includes(f));
  // Symfony commits its .env: the defaults of every machine, with no secret in them.
  if (files.includes("symfony.lock")) return files.includes(".env") ? [".env"] : [];
  return files
    .filter((f) => TELLS.test(f) && f.split("/").length <= 3 && !NOT_READ.test(f))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, 12);
}

/** The versions the preset can use, the preferred first. */
const VERSIONS = [4, 5, 3, 2];

/** Whether PHP 8.`minor` is one of those a constraint of composer.json takes. */
function accepts(constraint: string, minor: number): boolean {
  return constraint.split(/\s*\|\|?\s*/).some((range) =>
    range
      .replace(/^\s*(\S+)\s+-\s+(\S+)\s*$/, ">=$1 <=$2")
      .replace(/([<>=~^]+)\s+/g, "$1")
      .split(/[\s,]+/)
      .filter((part) => part !== "")
      .every((part) => {
        const m = /^([<>=~^!]*)v?(\d+|\*)(?:\.(\d+|\*))?(?:\.(\d+|\*))?/.exec(part);
        if (m === null || m[2] === "*" || m[1] === "!=") return true;
        const [major, y] = [Number(m[2]), m[3] === undefined || m[3] === "*" ? undefined : Number(m[3])];
        switch (m[1]) {
          case "^":
            return major === 8 && minor >= (y ?? 0);
          case "~":
            return major === 8 && (m[4] === undefined ? minor >= (y ?? 0) : minor === y);
          case ">":
          case ">=":
            return major < 8 || (major === 8 && minor >= (y ?? 0));
          case "<":
            return major > 8 || (major === 8 && minor < (y ?? 0));
          case "<=":
            return major > 8 || (major === 8 && minor <= (y ?? 99));
          default:
            return major === 8 && (y === undefined || minor === y);
        }
      }),
  );
}

/** The version for a constraint: undefined for the usual one, null when none of the preset's is taken. */
export function phpVersion(constraint: string | undefined): string | undefined | null {
  if (constraint === undefined) return undefined;
  const minor = VERSIONS.find((v) => accepts(constraint, v));
  return minor === undefined ? null : minor === VERSIONS[0] ? undefined : `8.${minor}`;
}

function required(text: string | undefined): Record<string, string> {
  try {
    const raw = (JSON.parse(text ?? "{}") as { require?: unknown } | null)?.require;
    return typeof raw === "object" && raw !== null ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

const valueIn = (example: string | undefined, name: string): string | undefined => new RegExp(`^[ \\t]*${name}[ \\t]*=[ \\t]*["']?([^\\s"'#]*)`, "m").exec(example ?? "")?.[1];

/** What a PHP project is, null for a directory that is none. `declared`: the engine of the database its compose file runs. */
export function phpApp(dir: SourceDir, example: string | undefined, declared?: ManagedEngine): PhpApp | null {
  const present = new Set(dir.files);
  if (!isPhp(present)) return null;
  const packages = required(dir.text("composer.json"));
  const version = phpVersion(packages.php);
  const notes = version === null ? [`composer.json asks for PHP ${packages.php}, which Keelson does not build: it has PHP 8.2 and later. The newest that is close is proposed; test it, or add a Dockerfile.`] : [];
  const base = { ...(version === undefined ? {} : { version: version ?? "8.2" }), notes, workers: [], env: {}, kept: [], secrets: [], redis: "predis/predis" in packages };
  if (present.has("artisan")) return laravel(dir, packages, example, declared, base);
  if (present.has("symfony.lock")) return symfony(dir, packages, declared, base);
  return plain(dir, packages, declared, base);
}

type Base = Omit<PhpApp, "stack" | "health">;

function laravel(dir: SourceDir, packages: Record<string, string>, example: string | undefined, declared: ManagedEngine | undefined, base: Base): PhpApp {
  const wanted = valueIn(example, "DB_CONNECTION");
  const engine = wanted === "pgsql" ? "postgres" : wanted === "mysql" || wanted === "mariadb" ? "mysql" : declared;
  // The values the example file gives to what can be kept in Redis: the defaults of the framework are the database.
  const stores = Object.fromEntries(["CACHE_STORE", "CACHE_DRIVER", "SESSION_DRIVER"].filter((n) => valueIn(example, n) === "redis").map((n) => [n, "redis"]));
  const horizon = "laravel/horizon" in packages;
  const queue = horizon ? "redis" : (valueIn(example, "QUEUE_CONNECTION") ?? "database");
  const redis = base.redis || horizon || queue === "redis" || Object.keys(stores).length > 0;
  // A worker needs a place both can reach. Without one, or without a job to do, what is queued is done at once.
  const works = (horizon || dir.files.some((f) => f.startsWith("app/Jobs/"))) && (queue === "redis" || (queue === "database" && engine !== undefined));
  const schedules = /\bSchedule::|\$schedule->\w+\(/.test((dir.text("routes/console.php") ?? "").concat((dir.text("app/Console/Kernel.php") ?? "").replace(/^\s*(?:\/\/|#|\*).*$/gm, "")));
  const migrate = ["php", "artisan", "migrate", "--force"];
  const notes = [...base.notes];
  const workers: PhpApp["workers"] = [];
  if (works) workers.push(horizon ? { name: "horizon", start: "php artisan horizon", why: "composer.json depends on Laravel Horizon: it does the queued jobs." } : { name: "queue", start: "php artisan queue:work --tries=3", why: "app/Jobs has jobs: this does the queued ones." });
  if (schedules && engine !== undefined) workers.push({ name: "scheduler", start: "php artisan schedule:work", why: "This Laravel application has scheduled tasks: this starts them on time." });
  if (schedules && engine === undefined) notes.push("Its scheduled tasks are not started: next to a SQLite database, no second program can read it safely. Use a database server, then add a service that runs php artisan schedule:work.");
  if (workers.length > 0) notes.push(`${workers.map((w) => w.name).join(" and ")} ${workers.length === 1 ? "does" : "do"} not see the files the pages keep in storage/app/: use an object storage if a job needs them.`);
  return {
    ...base,
    stack: "laravel",
    ...(engine === undefined ? { start: `${migrate.join(" ")} && keelson-serve` } : { engine, migrate }),
    redis,
    health: /\bhealth:\s*["'](\/[\w/-]*)["']/.exec(dir.text("bootstrap/app.php") ?? "")?.[1] ?? null,
    env: { DB_CONNECTION: engine === undefined ? "sqlite" : engine === "postgres" ? "pgsql" : "mysql", QUEUE_CONNECTION: works ? queue : "sync", ...stores },
    kept: [...(engine === undefined ? ["database/database.sqlite"] : []), "storage/app/"],
    workers,
    secrets: ["APP_KEY"],
    notes,
  };
}

function symfony(dir: SourceDir, packages: Record<string, string>, declared: ManagedEngine | undefined, base: Base): PhpApp {
  const env = dir.text(".env");
  const doctrine = ["doctrine/orm", "doctrine/dbal", "doctrine/doctrine-bundle", "symfony/orm-pack"].some((p) => p in packages);
  const url = doctrine ? /^[ \t]*DATABASE_URL[ \t]*=[ \t]*["']?([^"'\s]+)/m.exec(env ?? "")?.[1] : undefined;
  const engine = url === undefined ? (doctrine ? declared : undefined) : /^postgres/.test(url) ? "postgres" : /^(?:mysql|mariadb)/.test(url) ? "mysql" : undefined;
  const file = engine === undefined ? /^sqlite:\/\/\/%kernel\.project_dir%\/([^?]+)/.exec(url ?? "")?.[1].replaceAll("%kernel.environment%", "prod") : undefined;
  const migrates = dir.files.some((f) => /^migrations\/.+\.php$/.test(f));
  const migrate = ["php", "bin/console", "doctrine:migrations:migrate", "--no-interaction", "--allow-no-migration"];
  return {
    ...base,
    stack: "symfony",
    ...(engine === undefined ? (file !== undefined && migrates ? { start: `${migrate.join(" ")} && keelson-serve` } : {}) : { engine, ...(migrates ? { migrate } : {}) }),
    health: null,
    kept: file === undefined || !/^[\w./-]+$/.test(file) ? [] : [file],
    secrets: valueIn(env, "APP_SECRET") === undefined ? [] : ["APP_SECRET"],
  };
}

/** What a path in quotes is next to, in a file of PHP: __DIR__, or the folder of the page that runs. */
const FILES = [/\bnew\s+(?:\\?SQLite3)\(\s*(?:__DIR__\s*\.\s*)?["']([\w./-]+)["']/g, /["']sqlite:(?:["']\s*\.\s*__DIR__\s*\.\s*["'])?([\w./-]+)["']/g];
const FOLDERS = [/\bmove_uploaded_file\([^;]*?,\s*(?:__DIR__\s*\.\s*)?["']([\w./-]+\/)/g, /\$(?:target|upload|uploads)_?(?:dir|folder|path)\s*=\s*(?:__DIR__\s*\.\s*)?["']([\w./-]+)["']/gi];

function plain(dir: SourceDir, packages: Record<string, string>, declared: ManagedEngine | undefined, base: Base): PhpApp {
  const sources = phpFiles(dir.files).map((file) => ({ file, text: dir.text(file) ?? "" }));
  const all = sources.map((s) => s.text).join("\n");
  const engine = /\bmysqli\b|\bmysqli_connect\b|["']mysql:/.test(all) || "ext-mysqli" in packages || "ext-pdo_mysql" in packages ? "mysql" : /\bpg_connect\b|["']pgsql:/.test(all) || "ext-pgsql" in packages || "ext-pdo_pgsql" in packages ? "postgres" : declared;
  const named = (patterns: RegExp[], end: string) =>
    sources.flatMap(({ file, text }) =>
      patterns.flatMap((p) => [...text.matchAll(p)]).flatMap((m) => {
        const parts: string[] = file.split("/").slice(0, -1);
        for (const part of m[1].split("/")) {
          if (part === "" || part === ".") continue;
          if (part !== "..") parts.push(part);
          else if (parts.pop() === undefined) return [];
        }
        return parts.length === 0 ? [] : [parts.join("/") + end];
      }),
    );
  const wordpress = dir.files.includes("wp-includes/version.php");
  return {
    ...base,
    stack: "php",
    ...(engine === undefined ? {} : { engine }),
    redis: base.redis || /\bnew\s+\\?Redis\(/.test(all),
    health: null,
    kept: [...new Set([...named(FILES, ""), ...named(FOLDERS, "/"), ...(wordpress ? ["wp-content/uploads/"] : [])])].sort(),
    notes: [...base.notes, ...(wordpress ? ["This is WordPress itself: the WordPress template installs it with its database, and keeps the plugins you add from its own pages. From the repository, wp-config.php has to read its database from the environment."] : [])],
  };
}

/** Of the variables Laravel lists in every project, those that say nothing: they wait for a service most projects do not use. */
export function laravelUnused(example: string | undefined): (name: string) => boolean {
  return (name) => /^(?:DB|REDIS|MAIL|AWS|PUSHER|REVERB|ABLY|MEMCACHED)_/.test(name) && ["", "null", undefined].includes(valueIn(example, name));
}

/** Where Laravel looks for its database, and for its Redis. */
export const LARAVEL_DATABASE = { host: "DB_HOST", port: "DB_PORT", user: "DB_USERNAME", password: "DB_PASSWORD", database: "DB_DATABASE" };
export const LARAVEL_REDIS = { host: "REDIS_HOST", port: "REDIS_PORT" };
