import { describe, expect, it } from "vitest";
import { phpVersion } from "@/lib/php-app-core";
import { detectStack, wantedFiles } from "@/lib/stack-detect-core";

/** The detection of a repository that has these files, reading only those it asks for. */
function detect(texts: Record<string, string>, others: string[] = []) {
  const files = [...Object.keys(texts), ...others];
  const wanted = wantedFiles(files);
  return detectStack({ files, texts: Object.fromEntries(Object.entries(texts).filter(([path]) => wanted.includes(path))) });
}

const APP = "->withRouting(\n        web: __DIR__.'/../routes/web.php',\n        health: '/up',\n    )";
const EXAMPLE = (database: string, more = "") => `APP_NAME=Laravel\nAPP_KEY=\nDB_CONNECTION=${database}\n# DB_HOST=127.0.0.1\nDB_PASSWORD=\nQUEUE_CONNECTION=database\nREDIS_HOST=127.0.0.1\nREDIS_PASSWORD=null\nMAIL_PASSWORD=null\nAWS_SECRET_ACCESS_KEY=\nVITE_APP_KEY=x\n${more}`;
const laravel = (database: string, { require = {}, more = "", files = [], extra = {} }: { require?: Record<string, string>; more?: string; files?: string[]; extra?: Record<string, string> } = {}) =>
  detect(
    { "composer.json": JSON.stringify({ require: { php: "^8.3", "laravel/framework": "^13.0", ...require } }), "package.json": '{"scripts":{"build":"vite build","dev":"vite"},"devDependencies":{"vite":"8"}}', "bootstrap/app.php": APP, ".env.example": EXAMPLE(database, more), ...extra },
    ["artisan", "public/index.php", "vite.config.js", ...files],
  );

describe("a Laravel application", () => {
  it("is served by PHP, not as the files Vite builds, and keeps its SQLite database and what it stores", () => {
    const { services } = laravel("sqlite");
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({
      kind: "container",
      stack: "laravel",
      build: { preset: "php", start: "php artisan migrate --force && keelson-serve" },
      run: { port: 8080, health: { path: "/up" } },
      env: { DB_CONNECTION: "sqlite", QUEUE_CONNECTION: "sync" },
      kept: ["database/database.sqlite", "storage/app/"],
      secrets: ["APP_KEY"],
      routed: true,
    });
    expect(services[0].build?.php).toBeUndefined();
  });

  it("gets the database its example file names, in the variables it reads, and is migrated before each version", () => {
    for (const [connection, engine, name] of [["mysql", "mysql", "mysql"], ["mariadb", "mysql", "mysql"], ["pgsql", "postgres", "pgsql"]]) {
      const { services, notes } = laravel(connection);
      const [web, db] = services;
      expect(db).toMatchObject({ kind: "database", engine });
      expect(web).toMatchObject({ usesDatabase: [db.name], databaseEnv: [{ host: "DB_HOST", port: "DB_PORT", user: "DB_USERNAME", password: "DB_PASSWORD", database: "DB_DATABASE" }], env: { DB_CONNECTION: name }, kept: ["storage/app/"], beforeActivate: [{ command: ["php", "artisan", "migrate", "--force"] }] });
      expect(web.build?.start).toBeUndefined();
      expect(web.secrets).toEqual(["APP_KEY"]);
      expect(notes).toEqual([]);
    }
  });

  it("gets a worker for its jobs and one for its schedule, when they can reach the same database", () => {
    const files = { files: ["app/Jobs/SendInvoice.php"], extra: { "routes/console.php": "Schedule::command('report')->daily();" } };
    const { services } = laravel("mysql", files);
    expect(services.map((s) => s.name)).toEqual(["web", "queue", "scheduler", "db"]);
    expect(services[1]).toMatchObject({ build: { preset: "php", start: "php artisan queue:work --tries=3" }, usesDatabase: ["db"], routed: false, secrets: ["APP_KEY"], env: { QUEUE_CONNECTION: "database" } });
    expect(services[2].build?.start).toBe("php artisan schedule:work");
    // Two programs cannot share a SQLite file: what is queued is done at once.
    const alone = laravel("sqlite", files);
    expect(alone.services.map((s) => s.name)).toEqual(["web"]);
    expect(alone.services[0].env?.QUEUE_CONNECTION).toBe("sync");
    expect(alone.notes.join()).toContain("scheduled tasks are not started");
  });

  it("gets a Redis only when it uses one", () => {
    const { services } = laravel("mysql", { more: "CACHE_STORE=redis\n" });
    expect(services.find((s) => s.stack === "redis")).toBeDefined();
    expect(services[0]).toMatchObject({ env: { CACHE_STORE: "redis" }, usesServices: [{ service: "redis", env: { host: "REDIS_HOST", port: "REDIS_PORT" } }] });
    expect(laravel("mysql").services.some((s) => s.stack === "redis")).toBe(false);
  });

  it("asks for the secrets of its own, and not for those of services it does not use", () => {
    expect(laravel("mysql", { more: "STRIPE_SECRET=\nMAIL_API_TOKEN=abc\n" }).services[0].secrets).toEqual(["APP_KEY", "MAIL_API_TOKEN", "STRIPE_SECRET"]);
  });

  it("is read from the repository when its compose file is that of Sail", () => {
    const compose = "services:\n    laravel.test:\n        build:\n            context: ./vendor/laravel/sail/runtimes/8.4\n            dockerfile: Dockerfile\n        ports:\n            - '80:80'\n    mysql:\n        image: 'mysql/mysql-server:8.0'\n    mailpit:\n        image: 'axllent/mailpit:latest'\n";
    const { services } = laravel("mysql", { extra: { "compose.yaml": compose } });
    expect(services.map((s) => [s.name, s.stack])).toEqual([["web", "laravel"], ["db", "database"]]);
  });

  it("is built from its own Dockerfile when it has one", () => {
    const { services } = laravel("mysql", { extra: { Dockerfile: "FROM php:8.4\nCOPY . .\nEXPOSE 9000\nCMD x\n" } });
    expect(services[0]).toMatchObject({ stack: "laravel", build: { dockerfile: "Dockerfile" }, run: { port: 9000 }, usesDatabase: ["db"] });
    expect(services[0].build?.preset).toBeUndefined();
  });
});

describe("a Symfony application", () => {
  const symfony = (url: string, extra: Record<string, string> = {}) =>
    detect({ "composer.json": '{"require":{"php":">=8.4.1","doctrine/doctrine-bundle":"^3","symfony/framework-bundle":"^8"}}', ".env": `APP_ENV=dev\nAPP_SECRET=\n# DATABASE_URL="mysql://a"\nDATABASE_URL="${url}"\n`, ...extra }, ["symfony.lock", "bin/console", "public/index.php", "migrations/Version1.php"]);
  it("gets the database of its .env, and runs its migrations", () => {
    const { services, notes } = symfony("postgresql://app:!ChangeMe!@127.0.0.1:5432/app?serverVersion=16");
    expect(services[0]).toMatchObject({ stack: "symfony", build: { preset: "php" }, run: { health: { tcp: { port: 8080 } } }, usesDatabase: ["db"], secrets: ["APP_SECRET"], beforeActivate: [{ command: ["php", "bin/console", "doctrine:migrations:migrate", "--no-interaction", "--allow-no-migration"] }] });
    expect(services[0].databaseEnv).toBeUndefined();
    expect(services[1]).toMatchObject({ engine: "postgres" });
    expect(notes).toEqual([]);
  });
  it("keeps its SQLite file", () => {
    const { services } = symfony("sqlite:///%kernel.project_dir%/var/data_%kernel.environment%.db");
    expect(services).toHaveLength(1);
    expect(services[0]).toMatchObject({ kept: ["var/data_prod.db"], build: { start: expect.stringMatching(/migrate .*&& keelson-serve$/) } });
  });
  it("is found next to a compose file that only runs its database", () => {
    const { services } = symfony("postgresql://app@127.0.0.1/app", { "compose.yaml": "services:\n  database:\n    image: postgres:16-alpine\n    volumes:\n      - database_data:/var/lib/postgresql/data:rw\n" });
    expect(services.map((s) => s.stack)).toEqual(["symfony", "database"]);
    expect(services[0].usesDatabase).toEqual([services[1].name]);
  });
});

describe("a website in PHP", () => {
  it("is served from the folder of its pages, with the database and the files it uses", () => {
    const { services } = detect({ "index.php": "<?php require 'config/db.php';", "config/db.php": "<?php $db = new mysqli(getenv('DB_HOST'), getenv('DB_USER'), $_ENV['DB_PASS'], getenv('DB_NAME'));", "upload.php": "<?php move_uploaded_file($_FILES['f']['tmp_name'], __DIR__ . '/uploads/' . $name);" }, ["style.css"]);
    expect(services[0]).toMatchObject({ stack: "php", name: "web", build: { preset: "php" }, kept: ["uploads/"], usesDatabase: ["db"], databaseEnv: [{ host: "DB_HOST", user: "DB_USER", password: "DB_PASS", database: "DB_NAME" }] });
    expect(services[1]).toMatchObject({ engine: "mysql" });
  });
  it("says when its database cannot be told where it is", () => {
    const { notes } = detect({ "index.php": "<?php $db = new PDO('pgsql:host=localhost;dbname=x');" });
    expect(notes.join()).toContain("PostgreSQL");
  });
  it("is not told from a composer.json alone, nor from a page next to a server of another language", () => {
    expect(detect({ "composer.json": "{}" }, ["src/Thing.php"]).services).toEqual([]);
    expect(detect({ "package.json": '{"dependencies":{"express":"5"},"scripts":{"start":"node index.js"}}', "index.js": "app.listen(3000)", "public/index.php": "<?php" }).services[0].stack).toBe("node-api");
  });
});

it("chooses a version of PHP that composer.json takes", () => {
  const cases: [string | undefined, string | undefined | null][] = [[undefined, undefined], ["^8.2", undefined], [">=8.4.1", undefined], ["~8.3.0", "8.3"], ["8.2.*", "8.2"], ["^8.5", "8.5"], [">=8.1 <8.4", "8.3"], ["^7.4 || ^8.0", undefined], ["^7.4|^8.0", undefined], [">= 7.2", undefined], ["8.1 - 8.3", "8.3"], ["^7.4", null], ["8.1.*", null]];
  for (const [constraint, version] of cases) expect([constraint, phpVersion(constraint)]).toEqual([constraint, version]);
});

it("reads the code next to a compose file that only runs a database, whatever its language", () => {
  const { services, notes } = detect({ "package.json": '{"dependencies":{"express":"5","pg":"8"},"scripts":{"start":"node index.js"}}', "index.js": "app.listen(3000, process.env.DATABASE_URL)", "docker-compose.yml": "services:\n  postgres:\n    image: postgres:17\n  adminer:\n    image: adminer\n" });
  expect(services.map((s) => s.stack)).toEqual(["node-api", "database"]);
  expect(services[0].usesDatabase).toEqual([services[1].name]);
  expect(notes.join()).toContain("only runs what the code needs");
});
