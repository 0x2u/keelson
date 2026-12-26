import { describe, expect, it } from "vitest";
import { renderProject } from "@/lib/project-file-core";
import { detectStack, manualDraft, readCompose, rootsOf, secretNamesOf, wantedFiles, type RepoSnapshot } from "@/lib/stack-detect-core";

const snap = (texts: Record<string, string>, extra: string[] = []): RepoSnapshot => ({ files: [...Object.keys(texts), ...extra], texts });
const pkg = (deps: string[], scripts: Record<string, string> = {}, more: object = {}) => JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, "1"])), scripts, ...more });

describe("a project of Bun", () => {
  const SERVER = 'import { Database } from "bun:sqlite";\nconst db = new Database("data/app.db");\nBun.serve({ port: process.env.PORT ?? 4000, routes: { "/health": new Response("ok") } });';

  it("is installed and started with Bun, told by its lockfile", () => {
    const [s] = detectStack(snap({ "package.json": pkg([], {}, { module: "index.ts" }), "index.ts": SERVER }, ["bun.lock"])).services;
    expect(s).toMatchObject({ kind: "container", build: { preset: "node", start: "bun index.ts" }, kept: ["data/app.db"], run: { port: 4000 } });
    const [started] = detectStack(snap({ "package.json": pkg(["elysia"], { start: "bun src/index.ts" }) }, ["bun.lockb"])).services;
    expect(started.build).toEqual({ preset: "node", node: "22" });
  });

  it("is told by its commands when it has no lockfile, or the one of npm", () => {
    const scripts = { start: "bun run src/index.ts" };
    expect(detectStack(snap({ "package.json": pkg(["hono"], scripts) })).services[0].build).toMatchObject({ start: "bun start" });
    expect(detectStack(snap({ "package.json": pkg(["hono"], scripts) }, ["package-lock.json"])).services[0].build).toMatchObject({ start: "bun run start" });
    expect(detectStack(snap({ "package.json": pkg(["express"], { start: "node ." }) })).services[0].build?.start).toBeUndefined();
  });

  it("builds its sites and its packages with Bun", () => {
    expect(detectStack(snap({ "package.json": pkg(["vite"], { build: "vite build" }), "index.html": "" }, ["bun.lock"])).services[0].beforeBuild?.[0].command).toEqual(["sh", "-c", "npm install -g bun@1 && bun install --frozen-lockfile && bun run build"]);
    const root = pkg([], {}, { workspaces: ["apps/*"] });
    expect(detectStack(snap({ "package.json": root, "apps/api/package.json": pkg(["hono"], { build: "tsc", start: "bun dist/index.js" }) }, ["bun.lock"])).services[0].build).toMatchObject({ build_command: "bun install --frozen-lockfile && bun run --cwd apps/api build", start: "cd apps/api && bun start" });
  });
});

describe("detectStack", () => {
  it("proposes a server-rendered container for Next.js, with the preset and port 3000", () => {
    const d = detectStack(snap({ "package.json": pkg(["next", "react"]) }, ["pnpm-lock.yaml"]));
    expect(d.services).toHaveLength(1);
    expect(d.services[0]).toMatchObject({ kind: "container", stack: "nextjs", build: { preset: "nextjs", node: "22" }, run: { port: 3000 }, routed: true });
  });

  it("proposes a static service for a next export", () => {
    const d = detectStack(snap({ "package.json": pkg(["next"]), "next.config.mjs": 'export default { output: "export" }' }));
    expect(d.services[0]).toMatchObject({ kind: "static", stack: "ssg", from: ["out/**"] });
  });

  it("proposes a built static service for a Vite SPA with the package manager's commands", () => {
    const d = detectStack(snap({ "package.json": pkg(["vite", "react"], { build: "vite build" }) }, ["pnpm-lock.yaml", "index.html"]));
    const s = d.services[0];
    expect(s).toMatchObject({ kind: "static", stack: "vite-spa", from: ["dist/**"], serve: { tryFiles: ["{path}", "/index.html"] } });
    expect(s.beforeBuild?.[0].command[2]).toContain("pnpm install --frozen-lockfile && pnpm build");
  });

  it("proposes the node preset for an Express API, with the port of its start script", () => {
    const d = detectStack(snap({ "package.json": pkg(["express"], { start: "node server.js --port 4000" }) }));
    expect(d.services[0]).toMatchObject({ kind: "container", stack: "node-api", build: { preset: "node" }, run: { port: 4000 } });
  });

  it("builds from the Dockerfile when there is one, with its EXPOSE and HEALTHCHECK", () => {
    const d = detectStack(snap({ "package.json": pkg(["express"]), Dockerfile: "FROM node:22\nCOPY . .\nEXPOSE 8080\nHEALTHCHECK CMD true\n" }));
    expect(d.services[0]).toMatchObject({ build: { dockerfile: "Dockerfile" }, run: { port: 8080, health: { docker: true } } });
  });

  it("proposes a route-less replace-style container for a Discord bot and says it needs a discord connection", () => {
    const d = detectStack(snap({ "package.json": pkg(["discord.js"], {}, { main: "dist/index.js" }) }));
    expect(d.services[0]).toMatchObject({ stack: "discord-bot", routed: false, needs: ["discord"], run: { strategy: "replace", order: "stop_first", health: { none: true, stable_after: "20s" } }, build: { preset: "node", start: "node dist/index.js" } });
  });

  it("recognises a Telegram bot, and a Python bot from its requirements", () => {
    expect(detectStack(snap({ "package.json": pkg(["telegraf"], { start: "node ." }) })).services[0]).toMatchObject({ stack: "telegram-bot", needs: ["telegram"] });
    const py = detectStack(snap({ "requirements.txt": "discord.py==2.3\n", Dockerfile: "FROM python:3\nCOPY . .\n" }));
    expect(py.services[0]).toMatchObject({ stack: "discord-bot", build: { dockerfile: "Dockerfile" } });
  });

  it("proposes a files service published on tags for a Firefox extension, with the signing secrets", () => {
    const manifest = JSON.stringify({ manifest_version: 3, name: "x", action: {}, browser_specific_settings: { gecko: { id: "a@b" } } });
    const d = detectStack(snap({ "manifest.json": manifest, "package.json": pkg([], { build: "tsc" }) }));
    expect(d.services[0]).toMatchObject({ kind: "files", stack: "extension", onTag: "v*", secrets: ["WEB_EXT_API_KEY", "WEB_EXT_API_SECRET"] });
    expect(d.services[0].publish?.[0].from).toContain("web-ext-artifacts/*.xpi");
  });

  it("does not take a manifest.json that is not an extension's for one", () => {
    expect(detectStack(snap({ "manifest.json": JSON.stringify({ name: "pwa", start_url: "/" }) })).services).toEqual([]);
  });

  it("proposes the files of a plain static site", () => {
    const d = detectStack(snap({}, ["index.html", "style.css", "img/a.png", "README.md", "node_modules/x/y.js"]));
    expect(d.services[0]).toMatchObject({ kind: "static", stack: "static-site", from: ["*.css", "*.html", "img/**"] });
  });

  it("proposes Astro as a generated site", () => {
    expect(detectStack(snap({ "package.json": pkg(["astro"], { build: "astro build" }) })).services[0]).toMatchObject({ stack: "ssg", from: ["dist/**"] });
  });

  it("turns a compose file into several services, PostgreSQL into a managed database", () => {
    const compose = ["services:", "  web:", "    build: .", "    ports:", '      - "8080:3000"', "  worker:", "    build:", "      context: ./worker", "      dockerfile: Dockerfile.prod", "  db:", "    image: postgres:16", "    volumes:", "      - pgdata:/var/lib/postgresql/data", "  cache:", "    image: redis:7-alpine", "    volumes:", "      - cache:/data", "volumes:", "  pgdata:", "  cache:"].join("\n");
    const d = detectStack(snap({ "docker-compose.yml": compose }));
    const by = Object.fromEntries(d.services.map((s) => [s.name, s]));
    expect(Object.keys(by)).toEqual(["web", "worker", "db", "cache"]);
    expect(by.web).toMatchObject({ kind: "container", build: { dockerfile: "Dockerfile" }, run: { port: 3000 }, usesDatabase: ["db"], routed: true });
    expect(by.worker).toMatchObject({ build: { dockerfile: "Dockerfile.prod", context: "worker" }, routed: false, usesDatabase: ["db"] });
    expect(by.db).toMatchObject({ kind: "database", engine: "postgres", managed: true });
    expect(by.cache).toMatchObject({ image: "redis:7-alpine", run: { health: { exec: ["redis-cli", "ping"] }, volumes: ["cache:/data"] }, routed: false, volumeNames: ["cache"] });
  });

  it("adds a managed database when the code depends on a PostgreSQL client, and declares the secrets of .env.example", () => {
    const d = detectStack(snap({ "package.json": pkg(["next", "pg"]), ".env.example": "DATABASE_URL=\nSESSION_SECRET=x\nNEXT_PUBLIC_KEY=1\nPORT=3\n" }));
    const web = d.services.find((s) => s.kind === "container")!;
    expect(d.services.map((s) => s.name)).toEqual(["web", "db"]);
    expect(web.usesDatabase).toEqual(["db"]);
    expect(web.secrets).toEqual(["SESSION_SECRET"]);
  });

  it("reads a monorepo's packages as services of their own, named after their directory", () => {
    const d = detectStack(snap({ "apps/web/package.json": pkg(["next"]), "apps/api/package.json": pkg(["fastify"]) }));
    expect(d.services.map((s) => [s.name, s.build?.context])).toEqual([["api", "apps/api"], ["web", "apps/web"]]);
  });

  it.each([
    ["nuxt", ["nuxt", "vue"], { build: "nuxt build" }, "node .output/server/index.mjs"],
    ["sveltekit", ["@sveltejs/kit", "@sveltejs/adapter-node", "vite"], { build: "vite build" }, "node build"],
    ["astro", ["astro", "@astrojs/node"], { build: "astro build", start: "astro dev" }, "HOST=0.0.0.0 node dist/server/entry.mjs"],
    ["react-router", ["@react-router/dev", "@react-router/serve", "vite"], { build: "react-router build", start: "react-router-serve ./build/server/index.js" }, undefined],
    ["remix", ["@remix-run/serve", "vite"], { build: "remix vite:build", start: "remix-serve ./build/server/index.js" }, undefined],
  ])("proposes a server for %s, not the files of the Vite it is made with", (stack, deps, scripts, start) => {
    const [s] = detectStack(snap({ "package.json": pkg(deps, scripts as Record<string, string>) }, ["package-lock.json"])).services;
    expect(s).toMatchObject({ kind: "container", stack, build: { preset: "node", node: "22" }, run: { port: 3000, health: { path: "/" } } });
    expect(s.build?.start).toBe(start);
  });

  it("says that TanStack Start needs Nitro, only when it lacks it", () => {
    const start = (deps: string[]) => detectStack(snap({ "package.json": pkg(["@tanstack/react-start", "vite", ...deps], { build: "vite build" }) }));
    expect(start([]).notes.join(" ")).toContain("nitro()");
    expect(start(["nitro"])).toMatchObject({ notes: [], services: [{ kind: "container", stack: "tanstack-start", build: { start: "node .output/server/index.mjs" } }] });
  });

  it("has SvelteKit's automatic adapter make a Node.js server, and says so", () => {
    const d = detectStack(snap({ "package.json": pkg(["@sveltejs/kit", "@sveltejs/adapter-auto", "vite"], { build: "vite build" }) }));
    expect(d.services[0].build).toMatchObject({ build_command: "GCP_BUILDPACKS=1 npm run build", start: "node build" });
    expect(d.notes.join(" ")).toContain("@sveltejs/adapter-node");
    const inTurbo = detectStack(snap({ "package.json": pkg(["turbo"], {}, { workspaces: ["apps/*"] }), "apps/web/package.json": pkg(["@sveltejs/kit", "@sveltejs/adapter-auto"], { build: "vite build" }) }, ["package-lock.json"]));
    expect(inTurbo.services[0].build?.build_command).toBe("npm ci && GCP_BUILDPACKS=1 npx turbo run build --filter=./apps/web --env-mode=loose");
  });

  it("proposes files for the same frameworks when they make a site without a server", () => {
    const files = (texts: Record<string, string>) => detectStack(snap(texts)).services[0];
    expect(files({ "package.json": pkg(["nuxt"], { build: "nuxt generate" }) })).toMatchObject({ kind: "static", from: [".output/public/**"] });
    expect(files({ "package.json": pkg(["@sveltejs/kit", "@sveltejs/adapter-static", "vite"]) })).toMatchObject({ kind: "static", from: ["build/**"] });
    expect(files({ "package.json": pkg(["@react-router/dev", "@react-router/serve", "vite"]), "react-router.config.ts": "export default { ssr: false }" })).toMatchObject({ kind: "static", from: ["build/client/**"], serve: { tryFiles: ["{path}", "/index.html"] } });
  });

  it("proposes a server for a Vite project whose start script runs one, and files when it runs Vite", () => {
    expect(detectStack(snap({ "package.json": pkg(["vite"], { start: "node server.js" }) })).services[0]).toMatchObject({ kind: "container" });
    expect(detectStack(snap({ "package.json": pkg(["vite"], { start: "vite" }) })).services[0]).toMatchObject({ kind: "static" });
  });

  it("reads where Angular builds, and whether it has a server", () => {
    const angular = (options: object, builder = "@angular/build:application") => detectStack(snap({ "package.json": pkg(["@angular/core"], { build: "ng build", start: "ng serve" }), "angular.json": JSON.stringify({ projects: { ui: { projectType: "library", architect: { build: {} } }, shop: { projectType: "application", architect: { build: { builder, options } } } } }) })).services[0];
    expect(angular({})).toMatchObject({ kind: "static", from: ["dist/shop/browser/**"], serve: { tryFiles: ["{path}", "/index.html"] } });
    expect(angular({ outputPath: "dist/old" }, "@angular-devkit/build-angular:browser")).toMatchObject({ kind: "static", from: ["dist/old/**"] });
    expect(angular({ ssr: { entry: "src/server.ts" }, outputMode: "server" })).toMatchObject({ kind: "container", build: { preset: "node", start: 'NG_ALLOWED_HOSTS="${NG_ALLOWED_HOSTS:-*}" node dist/shop/server/server.mjs' } });
  });

  it("builds the packages of a monorepo from its root, with the lockfile they share", () => {
    const texts = {
      "package.json": pkg([], { build: "turbo build", start: "turbo start" }),
      "apps/web/package.json": pkg(["next"], {}, { name: "@acme/web" }),
      "apps/admin/package.json": pkg(["vite"], {}, { name: "@acme/admin" }),
      "packages/ui/package.json": pkg(["vite", "next"], {}, { exports: "./index.ts" }),
    };
    const d = detectStack(snap(texts, ["pnpm-workspace.yaml", "pnpm-lock.yaml", "apps/admin/index.html"]));
    expect(d.services.map((s) => s.name)).toEqual(["admin", "web"]);
    expect(d.services[0]).toMatchObject({ from: ["apps/admin/dist/**"], beforeBuild: [{ command: ["sh", "-c", "corepack enable && pnpm install --frozen-lockfile && pnpm --filter \"{./apps/admin}...\" --if-present run build"] }] });
    expect(d.services[1].build).toEqual({ preset: "nextjs", node: "22", install: "pnpm fetch", build_command: 'pnpm install --frozen-lockfile && pnpm --filter "{./apps/web}..." --if-present run build', start: 'cd apps/web && pnpm exec next start -p "$PORT"' });
  });

  it("builds with Turborepo when the monorepo has it, and leaves alone a package with a lockfile of its own", () => {
    const root = pkg(["turbo"], {}, { workspaces: ["apps/*"] });
    const shared = detectStack(snap({ "package.json": root, "apps/api/package.json": pkg(["fastify"], { start: "node ." }) }, ["package-lock.json"]));
    expect(shared.services[0].build).toMatchObject({ install: "true", build_command: "npm ci && npx turbo run build --filter=./apps/api", start: "cd apps/api && npm start" });
    const own = detectStack(snap({ "package.json": root, "apps/api/package.json": pkg(["fastify"], { start: "node ." }) }, ["package-lock.json", "apps/api/yarn.lock"]));
    expect(own.services[0].build).toEqual({ preset: "node", node: "22", context: "apps/api" });
  });

  it("only installs a package of a monorepo that has nothing to build", () => {
    const api = (lock: string, scripts: Record<string, string>) => detectStack(snap({ "package.json": pkg([], {}, { workspaces: ["apps/*"] }), "apps/api/package.json": pkg(["express"], { start: "node .", ...scripts }, { name: "@w/api" }) }, [lock])).services[0].build?.build_command;
    expect(api("package-lock.json", {})).toBe("npm ci");
    expect(api("package-lock.json", { build: "tsc" })).toBe("npm ci && npm run build --workspace=apps/api");
    expect(api("yarn.lock", { build: "tsc" })).toBe("yarn install --frozen-lockfile && yarn workspace @w/api run build");
  });

  it("builds a package's Dockerfile from the root of the monorepo when it copies from there", () => {
    const at = (dockerfile: string) => detectStack(snap({ "package.json": pkg([], {}, { workspaces: ["apps/*"] }), "apps/web/package.json": pkg(["next"]), "apps/web/Dockerfile": dockerfile }, ["package-lock.json"])).services[0].build;
    expect(at("FROM node\nCOPY apps/web ./\n")).toEqual({ dockerfile: "apps/web/Dockerfile" });
    expect(at("FROM node\nCOPY . .\n")).toEqual({ dockerfile: "Dockerfile", context: "apps/web" });
  });

  it("says when nothing is recognised", () => {
    expect(detectStack(snap({}, ["README.md"])).notes.join(" ")).toContain("Nothing here says what to run");
  });
});

describe("a Node.js API", () => {
  const api = (server: string, more: Record<string, string> = {}, manifest = pkg(["express"], {}, { main: "index.js" })) => detectStack(snap({ "package.json": manifest, "server.js": server, ...more }));

  it("does not build from a Dockerfile that takes no code and starts nothing", () => {
    const from = (Dockerfile: string) => detectStack(snap({ "package.json": pkg(["express"], { start: "node server.js" }), Dockerfile })).services[0].build;
    expect(from("FROM node:lts\nWORKDIR /app\n")).toMatchObject({ preset: "node" });
    expect(from("FROM node:lts\nCOPY . .\nCMD node server.js\n")).toEqual({ dockerfile: "Dockerfile" });
  });

  it("runs with no start script and no home page: its file, its port, and whether the port is open", () => {
    const d = api('const app = express();\napp.get("/users", list);\napp.listen(4000);\n');
    expect(d.services[0]).toMatchObject({ build: { preset: "node", start: "node server.js" }, run: { port: 4000, health: { tcp: { port: 4000 } } }, routed: true });
    expect(d.notes).toEqual([]);
  });

  it("asks the page made for it, else the home page", () => {
    expect(api('app.get("/", home); app.get("/healthz", ok); app.listen(process.env.PORT || 8081)').services[0].run).toEqual({ port: 8081, health: { path: "/healthz" } });
    expect(api("const db = process.env.DB_PORT || 5432; const port = process.env.PUBLIC_PORT || 3003; app.listen(port)").services[0].run?.port).toBe(3003);
    expect(api("app.get('/', home); app.listen(Number(process.env.PORT ?? 8082))").services[0].run).toEqual({ port: 8082, health: { path: "/" } });
  });

  it("says that Fastify only answers its own machine, unless it was told otherwise", () => {
    const fastify = pkg(["fastify"], { start: "node server.js" });
    expect(api("app.listen({ port: 3000 })", {}, fastify).notes.join(" ")).toContain("0.0.0.0");
    expect(api('app.listen({ port: 3000, host: "0.0.0.0" })', {}, fastify).notes).toEqual([]);
  });
});

describe("Python", () => {
  const py = (texts: Record<string, string>, extra: string[] = []) => detectStack(snap(texts, extra));

  it("serves FastAPI with uvicorn, and installs it when the project does not list it", () => {
    const main = 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/health")\ndef health(): ...\n';
    expect(py({ "requirements.txt": "fastapi\nuvicorn[standard]\n", "app/main.py": main }).services).toEqual([expect.objectContaining({ kind: "container", stack: "python", build: { preset: "python", start: "uvicorn app.main:app --host 0.0.0.0 --port $PORT" }, run: { port: 8000, health: { path: "/health" } }, routed: true })]);
    expect(py({ "pyproject.toml": '[project]\ndependencies = ["fastapi>=0.1"]\n', "src/shop/main.py": "app: FastAPI = FastAPI(\n)\n" }, ["uv.lock", "src/shop/__init__.py"]).services[0]).toMatchObject({ build: { build_command: "pip install uvicorn", start: "uvicorn shop.main:app --host 0.0.0.0 --port $PORT" }, run: { health: { tcp: { port: 8000 } } } });
  });

  it("serves Flask with gunicorn, from a variable or from the function that makes it", () => {
    expect(py({ "requirements.txt": "Flask==3\ngunicorn\n", "app.py": "app = Flask(__name__)\n" }).services[0].build).toEqual({ preset: "python", start: "gunicorn app:app --bind 0.0.0.0:$PORT --threads 8" });
    expect(py({ "requirements.txt": "flask\ngunicorn\n", "blog/__init__.py": "def create_app():\n    app = Flask(__name__)\n" }).services[0].build?.start).toBe("gunicorn 'blog:create_app()' --bind 0.0.0.0:$PORT --threads 8");
    expect(py({ "requirements.txt": "flask\ngunicorn\n", "blog/__init__.py": "def create_app():\n    app = Flask(__name__)\n", "wsgi.py": "from blog import create_app\napp = create_app()\n" }).services[0].build?.start).toContain("gunicorn wsgi:app ");
  });

  const manage = 'os.environ.setdefault("DJANGO_SETTINGS_MODULE", "shop.settings")\n';
  it("migrates Django before a new version, gathers its files without what only the server has, and declares its secret", () => {
    const d = py({ "requirements.txt": "django\ngunicorn\npsycopg[binary]\n", "manage.py": manage, "shop/settings.py": "SECRET_KEY = os.environ['SECRET_KEY']\nX = env('DATABASE_URL')\nSTATIC_ROOT = 'x'\n" });
    expect(d.services[0]).toMatchObject({
      build: { build_command: "DATABASE_URL=sqlite://:memory: SECRET_KEY=build python manage.py collectstatic --noinput", start: "gunicorn shop.wsgi --bind 0.0.0.0:$PORT --threads 8" },
      run: { health: { tcp: { port: 8000 } } },
      secrets: ["SECRET_KEY"],
      usesDatabase: ["db"],
      beforeActivate: [{ name: "migrate", command: ["sh", "-c", "python manage.py migrate --noinput"] }],
    });
    expect(d.services[1]).toMatchObject({ kind: "database", managed: true });
  });

  it("migrates the SQLite of a Django project where it is, and says that it does not last", () => {
    const d = py({ "requirements.txt": "django\ngunicorn\n", "manage.py": manage, "shop/settings.py": "" });
    expect(d.services[0].build?.start).toMatch(/^python manage.py migrate --noinput && gunicorn /);
    expect(d.services[0].beforeActivate).toBeUndefined();
    expect(d.notes.join(" ")).toContain("SQLite");
  });

  it("starts what a Procfile says", () => {
    const d = py({ "requirements.txt": "flask\n", "app.py": "app = Flask(__name__)\n", Procfile: "release: flask db upgrade\nweb: gunicorn app:app -w 3\n" });
    expect(d.services[0]).toMatchObject({ build: { preset: "python", start: "gunicorn app:app -w 3" }, beforeActivate: [{ command: ["sh", "-c", "flask db upgrade"] }] });
    expect(d.services[0].build?.build_command).toBeUndefined();
  });

  it("runs a bot or a script with no port", () => {
    const bot = py({ "requirements.txt": "discord.py==2.3\n", "bot.py": "client.run(token)\n" });
    expect(bot.services[0]).toMatchObject({ stack: "discord-bot", needs: ["discord"], routed: false, build: { preset: "python", start: "python bot.py" }, run: { health: { none: true } } });
    expect(bot.notes).toEqual([]);
    expect(py({ "requirements.txt": "requests\n", "main.py": "while True: work()\n" }).services[0]).toMatchObject({ routed: false, build: { start: "python main.py" }, run: { health: { none: true } } });
    expect(py({ "pyproject.toml": "", "main.py": 'HTTPServer(("", 8088), H).serve_forever()\n' }).services[0]).toMatchObject({ routed: true, run: { port: 8088, health: { tcp: { port: 8088 } } } });
  });

  it("says when nothing tells how it starts, and leaves out a folder that is only imported", () => {
    expect(py({ "requirements.txt": "requests\n" }).notes.join(" ")).toContain("build.start");
    expect(py({ "requirements.txt": "flask\n", "app.py": "app = Flask(__name__)\n", "libs/pyproject.toml": "" }).services.map((s) => s.dir)).toEqual([""]);
  });

  it("wins over a package.json that only makes its style sheets, and says so", () => {
    const d = py({ "requirements.txt": "flask\n", "app.py": "app = Flask(__name__)\n", "package.json": pkg(["vite", "tailwindcss"], { build: "vite build" }) });
    expect(d.services).toHaveLength(1);
    expect(d.services[0].stack).toBe("python");
    expect(d.notes.join(" ")).toContain("build script of package.json is not run");
  });

  it("takes the version the project asks for", () => {
    const version = (texts: Record<string, string>) => py({ "requirements.txt": "", "main.py": "", ...texts }).services[0].build?.python;
    const requires = (range: string) => version({ "pyproject.toml": `requires-python = "${range}"\n` });
    expect(version({})).toBeUndefined();
    expect(version({ ".python-version": "3.11.4\n" })).toBe("3.11");
    expect(version({ "runtime.txt": "python-3.10.2" })).toBe("3.10");
    expect([">=3.9", ">=3.14", ">=3.9,<3.12", "==3.11.*", "~=3.11.2", "~=3.10", "^3.8"].map(requires)).toEqual([undefined, "3.14", "3.11", "3.11", "3.11", undefined, undefined]);
  });
});

describe("Go", () => {
  const web = 'http.HandleFunc("GET /healthz", ok)\nhttp.ListenAndServe(":9090", nil)\n';

  it("builds the program at the root, on the port its source names", () => {
    expect(detectStack(snap({ "go.mod": "module x\n", "main.go": web })).services[0]).toMatchObject({ kind: "container", stack: "go", build: { preset: "go" }, run: { port: 9090, health: { path: "/healthz" } }, routed: true });
    expect(detectStack(snap({ "go.mod": "module x\n" })).services[0]).toMatchObject({ build: { preset: "go" }, run: { port: 8080, health: { tcp: { port: 8080 } } } });
  });

  it("builds the server among several programs, and names the others", () => {
    const d = detectStack(snap({ "go.mod": "module github.com/acme/shop\n\nrequire github.com/jackc/pgx/v5 v5.7.1\n", "cmd/worker/main.go": "", "cmd/api/main.go": web }));
    expect(d.services[0].build).toEqual({ preset: "go", build_command: "go build -o /out/app ./cmd/api" });
    expect(d.notes.join(" ")).toContain("./cmd/worker");
    expect(d.services[1]).toMatchObject({ kind: "database" });
  });

  it("knows a bot by its library", () => {
    expect(detectStack(snap({ "go.mod": "module x\nrequire github.com/bwmarrin/discordgo v0.28.1\n", "main.go": "" })).services[0]).toMatchObject({ stack: "discord-bot", routed: false, build: { preset: "go" } });
  });
});

describe("the readers", () => {
  it("asks only for files that exist, at the roots", () => {
    const files = ["package.json", "Dockerfile", "apps/web/package.json", "node_modules/a/package.json", "docker-compose.yml", ".env.example", "src/a.ts"];
    expect(wantedFiles(files)).toEqual(["package.json", "Dockerfile", "apps/web/package.json", "docker-compose.yml", ".env.example"]);
    expect(rootsOf(files).roots).toEqual(["", "apps/web"]);
  });

  it("lists compose services by indentation, ports by their container side", () => {
    const s = readCompose("services:\n  a:\n    image: x:1\n    ports:\n      - 127.0.0.1:80:8000/tcp\n  b:\n    build: ./b\n");
    expect(s).toMatchObject([{ name: "a", image: "x:1", ports: [8000] }, { name: "b", build: { context: "./b" } }]);
  });

  it("keeps only the names that look like secrets", () => {
    expect(secretNamesOf("API_KEY=\nDEBUG=1\n# TOKEN=\nexport DB_PASSWORD=a\nDISCORD_TOKEN=")).toEqual(["API_KEY", "DB_PASSWORD"]);
  });
});

describe("the source that is read", () => {
  it("is of the language of each directory, after every manifest, and never tests or examples", () => {
    const files = ["requirements.txt", "app.py", "shop/main.py", "tests/main.py", "shop/models.py", "api/go.mod", "api/main.go", "api/cmd/job/main.go", "web/package.json", "web/src/server.ts", ".env.example"];
    expect(wantedFiles(files)).toEqual(["requirements.txt", "api/go.mod", "web/package.json", ".env.example", "app.py", "shop/main.py", "api/main.go", "api/cmd/job/main.go", "web/src/server.ts"]);
  });
});

describe("the proposed file", () => {
  const spec = (over: Partial<Parameters<typeof renderProject>[0]>) => ({ project: "p", branch: "main", trigger: { kind: "auto" as const }, services: [], hosts: {}, connections: {}, ...over });

  it("writes a Next.js project in the order of the examples, with its route", () => {
    const d = detectStack(snap({ "package.json": pkg(["next"]) }));
    const text = renderProject(spec({ source: { repo: "acme/shop" }, services: d.services, hosts: { web: "shop.example.com" } }));
    expect(text).toBe(
      ["schema: 2", "project: p", "source: {repo: acme/shop}", "services:", "  web:", "    kind: container", '    build: {preset: nextjs, node: "22"}', "    run: {port: 3000, health: {path: /}}", "    on: {push: {branches: [main]}}", "routes:", "  - {host: shop.example.com, to: web}", ""].join("\n"),
    );
  });

  it("writes the bot with the chosen connection and no route", () => {
    const d = detectStack(snap({ "package.json": pkg(["discord.js"], { start: "node ." }) }));
    const text = renderProject(spec({ services: d.services, connections: { discord: "discord/helper" }, hosts: { bot: "x.example.com" } }));
    expect(text).toContain("    run:\n      strategy: replace\n      order: stop_first\n      health: {none: true, stable_after: 20s}\n      restart: unless-stopped");
    expect(text).toContain("    uses:\n      - {connection: discord/helper}");
    expect(text).not.toContain("routes:");
  });

  it("writes static, files, database and shared hosts", () => {
    const manifest = JSON.stringify({ manifest_version: 2, browser_action: {} });
    const ext = detectStack(snap({ "manifest.json": manifest })).services;
    const site = detectStack(snap({ "package.json": pkg(["vite"]) }, ["pnpm-lock.yaml"])).services;
    const names = [{ ...ext[0], name: "extension" }, { ...site[0], name: "landing" }];
    const text = renderProject(spec({ services: names, hosts: { extension: "x.example.com", landing: "x.example.com" } }));
    expect(text).toContain("    kind: files");
    expect(text).toContain("    publish:\n      - {target: local, from: [web-ext-artifacts/*.zip]}".replace("[web-ext-artifacts/*.zip]", '["web-ext-artifacts/*.zip"]'));
    expect(text).toContain("    on: {tag: \"v*\"}");
    expect(text).toContain("    serve: {try_files: [\"{path}\", /index.html]}");
    expect(text).toContain("  - {host: x.example.com, to: [extension, landing]}");
  });

  it("writes a tag trigger over every built service when asked", () => {
    const d = detectStack(snap({ "package.json": pkg(["express"]) }));
    expect(renderProject(spec({ services: d.services, trigger: { kind: "tag", glob: "rel-*" } }))).toContain('on: {tag: "rel-*"}');
  });

  it("writes a managed database and volumes", () => {
    const d = detectStack(snap({ "docker-compose.yml": "services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n    volumes:\n      - c:/data\n" }));
    const text = renderProject(spec({ services: d.services }));
    expect(text).toContain("  db:\n    kind: database\n    engine: postgres\n    managed: true\n    backups: {schedule: \"0 3 * * *\", keep: 14}");
    expect(text).toContain("resources: {volumes: {c: {}}}");
  });

  it("offers by-hand drafts that render", () => {
    expect(renderProject(spec({ services: [manualDraft("worker", "worker")] }))).toContain("kind: container");
  });
});
