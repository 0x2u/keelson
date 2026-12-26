import { describe, expect, it } from "vitest";
import { renderProject } from "@/lib/project-file-core";
import { detectStack, manualDraft, readCompose, rootsOf, secretNamesOf, wantedFiles, type RepoSnapshot } from "@/lib/stack-detect-core";

const snap = (texts: Record<string, string>, extra: string[] = []): RepoSnapshot => ({ files: [...Object.keys(texts), ...extra], texts });
const pkg = (deps: string[], scripts: Record<string, string> = {}, more: object = {}) => JSON.stringify({ dependencies: Object.fromEntries(deps.map((d) => [d, "1"])), scripts, ...more });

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
    const d = detectStack(snap({ "package.json": pkg(["express"]), Dockerfile: "FROM node:22\nEXPOSE 8080\nHEALTHCHECK CMD true\n" }));
    expect(d.services[0]).toMatchObject({ build: { dockerfile: "Dockerfile" }, run: { port: 8080, health: { docker: true } } });
  });

  it("proposes a route-less replace-style container for a Discord bot and says it needs a discord connection", () => {
    const d = detectStack(snap({ "package.json": pkg(["discord.js"], {}, { main: "dist/index.js" }) }));
    expect(d.services[0]).toMatchObject({ stack: "discord-bot", routed: false, needs: ["discord"], run: { strategy: "replace", order: "stop_first", health: { none: true, stable_after: "20s" } }, build: { preset: "node", start: "node dist/index.js" } });
  });

  it("recognises a Telegram bot, and a Python bot from its requirements", () => {
    expect(detectStack(snap({ "package.json": pkg(["telegraf"], { start: "node ." }) })).services[0]).toMatchObject({ stack: "telegram-bot", needs: ["telegram"] });
    const py = detectStack(snap({ "requirements.txt": "discord.py==2.3\n", Dockerfile: "FROM python:3\n" }));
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
    expect(by.cache).toMatchObject({ image: "redis:7-alpine", run: { health: { tcp: { port: 6379 } }, volumes: ["cache:/data"] }, routed: false, volumeNames: ["cache"] });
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

  it("says when a Go project has no Dockerfile, and when nothing is recognised", () => {
    const go = detectStack(snap({ "go.mod": "module x\n" }));
    expect(go.services[0]).toMatchObject({ stack: "go" });
    expect(go.notes.join(" ")).toContain("needs a Dockerfile");
    expect(detectStack(snap({}, ["README.md"])).notes.join(" ")).toContain("Nothing here says what to run");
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
