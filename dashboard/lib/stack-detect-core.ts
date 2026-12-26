// What a repository is, told from its list of files and the text of a few of them: the first half of the new-project
// wizard. The answer is a draft of the project's services (never a decision: the operator reads the proposed file and edits
// it), so every guess here is shown with the reason it was made. Pure; the repository is read in lib/repo-read.ts, and what
// the source says of how a program starts in lib/stack-source-core.ts.

import { keptPaths, prismaFile } from "@/lib/kept-files-core";
import type { AddressEnv } from "@/lib/given-address-core";
import { DATABASE_VARIABLE, databaseDraft, databaseEnv, databaseScheme, ENGINE_NAMES, variablesOf, wantsEngine, type Dependencies, type ManagedEngine } from "@/lib/managed-database-core";
import { isPhp, LARAVEL_DATABASE, LARAVEL_REDIS, laravelUnused, phpApp, type PhpApp } from "@/lib/php-app-core";
import { REDIS_VARIABLE, redisDraft, redisEnv, wantsRedis } from "@/lib/redis-core";
import { SCRIPT_TIMEOUT } from "@/lib/service-edit-core";
import { PYTHON_MANIFESTS, goProgram, keepsGoing, nodeSource, nodeStart, portOf, probeOf, pythonApp, pythonDepends, pythonScripts, pythonVersion, sourceFiles, type SourceDir } from "@/lib/stack-source-core";

export type StackId = "nextjs" | "nextjs-export" | "nuxt" | "sveltekit" | "astro" | "react-router" | "remix" | "tanstack-start" | "nitro" | "angular" | "vite-spa" | "ssg" | "node-api" | "discord-bot" | "telegram-bot" | "slack-bot" | "extension" | "static-site" | "dockerfile" | "go" | "python" | "laravel" | "symfony" | "php" | "compose-image" | "compose-build" | "database" | "redis" | "image";

/** The kinds of service the model has and the wizard writes. */
export type ServiceKind = "container" | "static" | "files" | "job" | "database";

export interface Step {
  name: string;
  image: string;
  command: string[];
  secrets?: string[];
  retry?: { attempts: number; backoff: string };
}

export type Probe = { path: string } | { none: true; stable_after: string } | { tcp: { port: number } } | { docker: true } | { exec: string[] };

/** One service of the proposed file, with what the file needs to say about it and why it was proposed. */
export interface ServiceDraft {
  name: string;
  kind: ServiceKind;
  stack: StackId;
  /** One sentence: what was found that made this service. */
  why: string;
  /** The directory of the repository it lives in; "" for the root. */
  dir: string;
  image?: string;
  build?: { preset?: "nextjs" | "node" | "vite" | "static" | "python" | "go" | "php"; dockerfile?: string; context?: string; node?: string; python?: string; php?: string; install?: string; build_command?: string; start?: string; keep?: string[] };
  /** What the program writes and a deployment must not erase, by its path in the build context; written as `build.keep` (lib/kept-files-core.ts). */
  kept?: string[];
  /** Variables with a value that is no secret. */
  env?: Record<string, string>;
  run?: { port?: number; health?: Probe; strategy?: "replace"; order?: "stop_first"; restart?: string; volumes?: string[] };
  /** job: when it runs; absent, it runs when someone starts it. */
  schedule?: string;
  /** job: the time zone its schedule is read in. */
  timezone?: string;
  /** job: how long a run may take. */
  timeout?: string;
  /** static and files: the globs of what is served or published. */
  from?: string[];
  beforeBuild?: Step[];
  steps?: Step[];
  /** files: where the result is published. Only `local` is implemented, so it is the only one the wizard writes. */
  publish?: { target: "local"; from: string[] }[];
  serve?: { tryFiles: string[] };
  keep?: number;
  /** A tag glob instead of a push to the branch: what a release is. */
  onTag?: string;
  engine?: ManagedEngine;
  /** database: on a server the platform runs rather than an external one. */
  managed?: boolean;
  backups?: { schedule: string; keep: number };
  /** Names of the services this one reads a database from (`uses: [{database: db, env: DATABASE_URL}]`). */
  usesDatabase?: string[];
  /** The variables it receives their address in, when it is not DATABASE_URL, and the scheme of the URL its driver wants. */
  databaseEnv?: AddressEnv[];
  databaseScheme?: string;
  /** The other containers of the project it receives the address of, and in which variable. */
  usesServices?: { service: string; env: AddressEnv }[];
  /** Connection types the service reads (discord, telegram, slack): the operator picks the connection of each type. */
  needs: string[];
  /** Variables the repository's example file lists that look like secrets: declared by name, never given a value. */
  secrets: string[];
  /** Commands to run before a new version takes traffic (a migration). */
  beforeActivate?: { name: string; command: string[] }[];
  /** The service answers HTTP to the world: it gets a route when the operator types a host. */
  routed: boolean;
  /** Named volumes the service mounts, declared under resources. */
  volumeNames?: string[];
}

export interface Detection {
  services: ServiceDraft[];
  /** What is worth saying and is not a service: a Dockerfile that is missing, a directory left out. */
  notes: string[];
}

/** A repository as the detection sees it. */
export interface RepoSnapshot {
  /** Every path of the repository (files only, slash separated); a truncated listing is still usable. */
  files: readonly string[];
  /** The text of the files `wantedFiles` asked for, by path; a missing file is absent. */
  texts: Readonly<Record<string, string>>;
}

// ---- Which files are worth reading ---------------------------------------------------------------------------------------

const SKIPPED_DIRS = new Set(["node_modules", ".git", "vendor", "dist", "build", "out", ".next", "target", "__pycache__", "venv", ".venv", "docs", "test", "tests", "examples", "example", "fixtures", "e2e", "scripts"]);

/** The most directories below the root that are read as a service of their own. */
export const MAX_ROOTS = 6;
/** The most files read for one repository. */
export const MAX_READ = 60;

const COMPOSE_NAMES = ["docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml"];
const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.template"];
const NEXT_CONFIGS = ["next.config.js", "next.config.mjs", "next.config.ts", "next.config.cjs"];
const ROUTER_CONFIGS = ["react-router.config.ts", "react-router.config.js"];
const PER_ROOT = ["package.json", "Dockerfile", "manifest.json", "go.mod", "composer.json", ...PYTHON_MANIFESTS, "angular.json", ...NEXT_CONFIGS, ...ROUTER_CONFIGS];

const dirOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const join = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);
const depthOf = (dir: string): number => (dir === "" ? 0 : dir.split("/").length);

/**
 * The directories that are read as services: the root, then the directories up to two levels down that hold a manifest of
 * their own (a monorepo's `apps/web`, `services/api`), the shallowest first and at most MAX_ROOTS in all.
 */
export function rootsOf(files: readonly string[]): { roots: string[]; omitted: number } {
  const manifests = new Set(["package.json", "Dockerfile", "go.mod", "composer.json", "manifest.json", ...PYTHON_MANIFESTS]);
  const found = new Set<string>();
  for (const f of files) {
    const dir = dirOf(f);
    const name = f.slice(dir === "" ? 0 : dir.length + 1);
    if (dir === "" || depthOf(dir) > 2 || !manifests.has(name)) continue;
    if (dir.split("/").some((part) => SKIPPED_DIRS.has(part) || part.startsWith("."))) continue;
    found.add(dir);
  }
  const ordered = [...found].sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b));
  return { roots: ["", ...ordered.slice(0, MAX_ROOTS - 1)], omitted: Math.max(0, ordered.length - (MAX_ROOTS - 1)) };
}

/** The files of a directory, by their path inside it. */
const filesIn = (files: readonly string[], dir: string): string[] => (dir === "" ? [...files] : files.filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)));

/** The paths to read, from the file list: only those that exist, and no more than MAX_READ. The manifests first, the source last. */
export function wantedFiles(files: readonly string[]): string[] {
  const present = new Set(files);
  const wanted: string[] = [];
  const add = (path: string) => {
    if (present.has(path) && !wanted.includes(path)) wanted.push(path);
  };
  const { roots } = rootsOf(files);
  for (const root of roots) for (const name of PER_ROOT) add(join(root, name));
  for (const name of [...COMPOSE_NAMES, ...ENV_EXAMPLES, "prisma/schema.prisma"]) add(name);
  for (const root of roots) for (const name of sourceFiles(filesIn(files, root))) add(join(root, name));
  return wanted.slice(0, MAX_READ);
}

// ---- Reading the manifests --------------------------------------------------------------------------------------------------

interface PackageJson {
  name?: string;
  main?: string;
  /** It is made to be imported by others: it says what it exports. */
  library: boolean;
  /** It lists the packages of a monorepo. */
  workspaces: boolean;
  scripts: Record<string, string>;
  deps: Set<string>;
}

function readPackage(text: string | undefined): PackageJson | null {
  if (text === undefined) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const o = raw as Record<string, unknown>;
    const names = (key: string): string[] => (typeof o[key] === "object" && o[key] !== null ? Object.keys(o[key] as object) : []);
    const scripts: Record<string, string> = {};
    if (typeof o.scripts === "object" && o.scripts !== null) for (const [k, v] of Object.entries(o.scripts)) if (typeof v === "string") scripts[k] = v;
    return { ...(typeof o.name === "string" ? { name: o.name } : {}), ...(typeof o.main === "string" ? { main: o.main } : {}), library: ["main", "module", "exports", "types"].some((k) => k in o), workspaces: "workspaces" in o, scripts, deps: new Set([...names("dependencies"), ...names("devDependencies")]) };
  } catch {
    return null;
  }
}

/** Whether a Dockerfile only makes the place a developer works in: it takes no code and starts nothing, a compose file does both. */
const isWorkImage = (text: string | undefined): boolean => text !== undefined && /^\s*FROM\s/im.test(text) && !/^\s*(?:COPY|ADD|CMD|ENTRYPOINT)\s/im.test(text);

/** What the Dockerfile says about how to run the container. */
export interface DockerfileFacts {
  port: number | null;
  healthcheck: boolean;
}

export function parseDockerfile(text: string): DockerfileFacts {
  let port: number | null = null;
  let healthcheck = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (/^HEALTHCHECK\s+(?!NONE\b)/i.test(line)) healthcheck = true;
    if (port === null) {
      const m = /^EXPOSE\s+(\d{1,5})(?:\/(?:tcp|udp))?\b/i.exec(line);
      if (m) port = Number(m[1]);
    }
  }
  return { port: port !== null && port >= 1 && port <= 65535 ? port : null, healthcheck };
}

interface PackageManager {
  name: "pnpm" | "yarn" | "npm" | "bun";
  install: string;
  /** How a script of package.json is run, and a program of node_modules. */
  run: string;
  exec: string;
}

const PNPM: PackageManager = { name: "pnpm", install: "pnpm install --frozen-lockfile", run: "pnpm", exec: "pnpm exec" };
const YARN: PackageManager = { name: "yarn", install: "yarn install --frozen-lockfile", run: "yarn", exec: "yarn" };
const NPM: PackageManager = { name: "npm", install: "npm ci", run: "npm run", exec: "npx" };
const BUN: PackageManager = { name: "bun", install: "bun install --frozen-lockfile", run: "bun run", exec: "bunx" };

/** The package manager of a directory, told by its lockfile; undefined when it has none. */
function lockedBy(files: ReadonlySet<string>, dir: string): PackageManager | undefined {
  if (files.has(join(dir, "pnpm-lock.yaml"))) return PNPM;
  if (files.has(join(dir, "yarn.lock"))) return YARN;
  if (files.has(join(dir, "package-lock.json"))) return NPM;
  return files.has(join(dir, "bun.lock")) || files.has(join(dir, "bun.lockb")) ? BUN : undefined;
}

/** Whether the program is written for Bun: its start script calls it, or it has the types of Bun and no start script. */
const runsOnBun = (pkg: PackageJson | null): boolean => pkg !== null && (pkg.scripts.start === undefined ? pkg.deps.has("@types/bun") || pkg.deps.has("bun-types") : /\bbunx?\s/.test(pkg.scripts.start));

/** How the Node.js code of a directory is installed and built. */
interface NodeProject {
  pm: PackageManager;
  /** It is a package of a monorepo: installed from the root of the repository, whose lockfile it shares. */
  workspace?: { dir: string; name?: string; turbo: boolean; /** It has something to build. */ builds: boolean };
}

/** The root of a monorepo: package.json lists its packages, or pnpm-workspace.yaml does. */
const isWorkspaceRoot = (files: ReadonlySet<string>, root: PackageJson | null): boolean => root !== null && (root.workspaces || files.has("pnpm-workspace.yaml"));

function nodeProject(files: ReadonlySet<string>, dir: string, pkg: PackageJson | null, root: PackageJson | null): NodeProject {
  const own = lockedBy(files, dir);
  const shared = lockedBy(files, "");
  if (dir !== "" && own === undefined && shared !== undefined && isWorkspaceRoot(files, root)) {
    return { pm: shared, workspace: { dir, ...(pkg?.name === undefined ? {} : { name: pkg.name }), turbo: root!.deps.has("turbo"), builds: pkg?.scripts.build !== undefined } };
  }
  return { pm: own ?? (runsOnBun(pkg) ? { ...BUN, install: "bun install" } : { ...NPM, install: "npm install" }) };
}

/**
 * The command that builds the code, once installed, from where it is installed; null when there is nothing to build. Of a
 * monorepo, what the package needs is built before it, by Turborepo or by pnpm: the others do not know the order.
 */
function buildOf({ pm, workspace }: NodeProject): string | null {
  if (!workspace) return `${pm.run} build`;
  const { dir, name, turbo, builds } = workspace;
  if (turbo) return `${pm.exec} turbo run build --filter=./${dir}`;
  if (pm.name === "pnpm") return `pnpm --filter "{./${dir}}..." --if-present run build`;
  if (!builds) return null;
  if (pm.name === "bun") return `bun run --cwd ${dir} build`;
  if (pm.name === "yarn" && name !== undefined) return `yarn workspace ${name} run build`;
  return pm.name === "yarn" ? `yarn --cwd ${dir} run build` : `npm run build --workspace=${dir}`;
}

const NODE_IMAGE = "node:22-bookworm-slim";

/** The step that installs and builds, on a machine that has nothing but Node.js. */
function buildStep(project: NodeProject, dir: string): Step {
  const { pm, workspace } = project;
  const parts = [...(dir === "" || workspace ? [] : [`cd ${dir}`]), ...(pm.name === "npm" ? [] : pm.name === "bun" ? ["npm install -g bun@1"] : ["corepack enable"]), pm.install, buildOf(project)];
  return { name: "build", image: NODE_IMAGE, command: ["sh", "-c", parts.filter((p) => p !== null).join(" && ")] };
}

/** A build with a preset: of the directory, or of the whole repository for a package of a monorepo. */
function presetBuild(preset: "nextjs" | "node", project: NodeProject, dir: string, options: { start?: string; build?: string } = {}): NonNullable<ServiceDraft["build"]> {
  const { pm, workspace } = project;
  if (!workspace) return { preset, node: "22", ...(dir === "" ? {} : { context: dir }), ...(options.build === undefined ? {} : { build_command: options.build }), ...(options.start === undefined ? {} : { start: options.start }) };
  const start = options.start ?? (preset === "nextjs" ? `${pm.exec} next start -p "$PORT"` : `${pm.name} start`);
  // The packages are not there yet when the preset installs: it fetches what the lockfile names, and the build installs.
  return { preset, node: "22", install: pm.name === "pnpm" ? "pnpm fetch" : "true", build_command: [pm.install, options.build ?? buildOf(project)].filter((c) => c !== null).join(" && "), start: `cd ${dir} && ${start}` };
}

// ---- Frameworks ---------------------------------------------------------------------------------------------------------

const BOTS: { stack: "discord-bot" | "telegram-bot" | "slack-bot"; type: string; node: string[]; python: string[]; go: string[] }[] = [
  { stack: "discord-bot", type: "discord", node: ["discord.js", "eris", "@discordjs/voice", "discord-interactions"], python: ["discord.py", "py-cord", "disnake", "nextcord", "discord"], go: ["github.com/bwmarrin/discordgo", "github.com/disgoorg/disgo"] },
  { stack: "telegram-bot", type: "telegram", node: ["telegraf", "grammy", "node-telegram-bot-api", "@grammyjs/runner"], python: ["python-telegram-bot", "aiogram", "pytelegrambotapi", "telebot"], go: ["github.com/go-telegram-bot-api/", "github.com/go-telegram/bot", "gopkg.in/telebot", "gopkg.in/tucnak/telebot", "github.com/mymmrac/telego"] },
  { stack: "slack-bot", type: "slack", node: ["@slack/bolt", "@slack/web-api"], python: ["slack-bolt", "slack_bolt", "slack-sdk", "slack_sdk"], go: ["github.com/slack-go/slack"] },
];

const SERVER_FRAMEWORKS = ["express", "fastify", "koa", "hono", "@nestjs/core", "@hapi/hapi", "restify", "@trpc/server", "polka", "elysia"];

/**
 * Frameworks whose build writes a Node.js server: the dependency that tells, and the command that starts it (none: the start
 * script). Told before Vite and the site generators, which most of them are made with.
 */
const SERVERS: { dep: string; stack: StackId; label: string; start?: string }[] = [
  { dep: "nuxt", stack: "nuxt", label: "Nuxt", start: "node .output/server/index.mjs" },
  { dep: "@sveltejs/adapter-node", stack: "sveltekit", label: "SvelteKit", start: "node build" },
  { dep: "@astrojs/node", stack: "astro", label: "the Node.js server of Astro", start: "HOST=0.0.0.0 node dist/server/entry.mjs" },
  { dep: "@react-router/serve", stack: "react-router", label: "React Router" },
  { dep: "@remix-run/serve", stack: "remix", label: "Remix" },
  { dep: "@tanstack/react-start", stack: "tanstack-start", label: "TanStack Start", start: "node .output/server/index.mjs" },
  { dep: "nitro", stack: "nitro", label: "Nitro", start: "node .output/server/index.mjs" },
];

/** Static site generators: the dependency that tells, and where it writes the site. */
const GENERATORS: { dep: string; label: string; out: string }[] = [
  { dep: "astro", label: "Astro", out: "dist" },
  { dep: "@11ty/eleventy", label: "Eleventy", out: "_site" },
  { dep: "gatsby", label: "Gatsby", out: "public" },
  { dep: "@docusaurus/core", label: "Docusaurus", out: "build" },
  { dep: "vitepress", label: "VitePress", out: ".vitepress/dist" },
  { dep: "react-scripts", label: "Create React App", out: "build" },
  { dep: "@sveltejs/adapter-static", label: "SvelteKit (static adapter)", out: "build" },
];

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|_KEY$|^KEY$)/;
/** Variables that are the platform's or a connection's to give: never declared as a secret to type. */
const PROVIDED = /^(PORT|NODE_ENV|HOSTNAME|DATABASE_URL|DISCORD_.*|TELEGRAM_.*|SLACK_.*)$/;

const isSecretName = (name: string): boolean => SECRET_NAME.test(name) && !PROVIDED.test(name) && !/^(?:NEXT_PUBLIC|VITE)_/.test(name);

/** The variables an example file lists that look like secrets, sorted, without duplicates. */
export function secretNamesOf(text: string | undefined): string[] {
  if (text === undefined) return [];
  const names = new Set<string>();
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (m && isSecretName(m[1])) names.add(m[1]);
  }
  return [...names].sort();
}

/** The command that starts a program when `npm start` is not there. */
const startOf = (pkg: PackageJson, dir: SourceDir, pm: PackageManager): string | undefined => {
  // The agent adds Bun to the image of another package manager when a command names it.
  if (pkg.scripts.start !== undefined) return pm.name !== "bun" && runsOnBun(pkg) ? "bun run start" : pm.install === "bun install" ? "bun start" : undefined;
  return nodeStart(dir, pkg.main, pkg.deps, pm.name === "bun" || runsOnBun(pkg));
};

/** Whether a start script serves the application for real, and is not the development server of a site made of files. */
const startsServer = (script: string | undefined): boolean => script !== undefined && !/\b(?:vite|serve|http-server|astro|ng|react-scripts|gatsby|eleventy|docusaurus|vitepress)\b/.test(script);

/**
 * What angular.json says of the application: where its build goes, and whether it has a server. That server refuses the hosts
 * it was not told of; the proxy already passes only those of the routes, so it is told to take them all.
 */
function readAngular(text: string | undefined): { out: string; server?: string } | null {
  if (text === undefined) return null;
  try {
    const raw = JSON.parse(text) as { projects?: Record<string, { projectType?: string; architect?: { build?: { builder?: string; options?: { outputPath?: unknown; ssr?: unknown; outputMode?: string } } } }> };
    const app = Object.entries(raw.projects ?? {}).find(([, p]) => p.projectType !== "library" && p.architect?.build !== undefined);
    if (!app) return null;
    const [name, { architect }] = app;
    const { builder = "", options = {} } = architect!.build!;
    const base = (typeof options.outputPath === "string" ? options.outputPath : `dist/${name}`).replace(/^\.\//, "").replace(/\/$/, "");
    // The builder of Angular 17 and later puts the pages apart from the server.
    if (!builder.endsWith(":application")) return { out: base };
    const server = Boolean(options.ssr) && options.outputMode !== "static";
    return { out: `${base}/browser`, ...(server ? { server: `NG_ALLOWED_HOSTS="\${NG_ALLOWED_HOSTS:-*}" node ${base}/server/server.mjs` } : {}) };
  } catch {
    return null;
  }
}

const portFromScript = (script: string | undefined): number | null => {
  const m = script === undefined ? null : /(?:--port|-p)[ =](\d{2,5})\b/.exec(script);
  return m ? Number(m[1]) : null;
};

/** Whether next.config says `output: "export"`: a static site, not a server. */
const exportsStatically = (text: string | undefined): boolean => text !== undefined && /output\s*:\s*['"]export['"]/.test(text);

function nameFor(base: string, taken: Set<string>): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "service";
  let name = clean;
  for (let i = 2; taken.has(name); i++) name = `${clean}-${i}`;
  taken.add(name);
  return name;
}

// ---- docker-compose -----------------------------------------------------------------------------------------------------------

interface ComposeService {
  name: string;
  image?: string;
  build?: { context?: string; dockerfile?: string };
  ports: number[];
  volumes: string[];
  /** Its variables, with the value written. */
  env: Record<string, string>;
}

const indentOf = (line: string): number => line.length - line.trimStart().length;
const unquote = (v: string): string => v.replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");

/**
 * The services of a compose file, read by indentation: the keys under `services:` and, for each service, `image`, `build`
 * (a path or a mapping with `context` and `dockerfile`), `ports`, `volumes` and `environment`. Anything else in the file is left alone: the
 * proposal is a draft, and an anchor or an extension field the reader does not follow only means a field the operator adds.
 */
export function readCompose(text: string): ComposeService[] {
  const lines = text.split("\n").filter((l) => l.trim() !== "" && !l.trim().startsWith("#"));
  const start = lines.findIndex((l) => /^services:\s*$/.test(l));
  if (start < 0) return [];
  const out: ComposeService[] = [];
  let serviceIndent = -1;
  let current: ComposeService | null = null;
  let section: "build" | "ports" | "volumes" | "environment" | null = null;
  let sectionIndent = 0;
  for (const line of lines.slice(start + 1)) {
    const indent = indentOf(line);
    const body = line.trim();
    if (indent === 0) break;
    if (serviceIndent < 0) serviceIndent = indent;
    if (indent === serviceIndent) {
      const m = /^([A-Za-z0-9_.-]+):\s*$/.exec(body);
      current = m ? { name: m[1], ports: [], volumes: [], env: {} } : null;
      if (current) out.push(current);
      section = null;
      continue;
    }
    if (!current) continue;
    if (section !== null && indent > sectionIndent) {
      if (section === "build") {
        const m = /^(context|dockerfile):\s*(.+)$/.exec(body);
        if (m) current.build = { ...current.build, [m[1]]: unquote(m[2]) };
      } else if (section === "environment") {
        // "NAME: value", or "- NAME=value".
        const m = /^(?:-\s*["']?([A-Za-z_]\w*)(?:=(.*?))?["']?|([A-Za-z_]\w*):\s*(.*))$/.exec(body);
        if (m) current.env[m[1] ?? m[3]] = unquote(m[2] ?? m[4] ?? "");
      } else if (body.startsWith("- ")) {
        const item = unquote(body.slice(2));
        if (section === "ports") {
          // "8080:80", "127.0.0.1:8080:80", "80" and "80/tcp": the container's side is the last number.
          const m = /(\d{1,5})(?:\/\w+)?$/.exec(item);
          if (m) current.ports.push(Number(m[1]));
        } else {
          current.volumes.push(item);
        }
      }
      continue;
    }
    section = null;
    const kv = /^([a-z_]+):\s*(.*)$/.exec(body);
    if (!kv) continue;
    const [, key, value] = kv;
    if (key === "image" && value !== "") current.image = unquote(value);
    else if (key === "build") {
      if (value === "") {
        section = "build";
        sectionIndent = indent;
        current.build = {};
      } else current.build = { context: unquote(value) };
    } else if ((key === "ports" || key === "volumes" || key === "environment") && value === "") {
      section = key;
      sectionIndent = indent;
    }
  }
  return out;
}

const normalizeDir = (path: string): string => path.replace(/^\.\//, "").replace(/^\.$/, "").replace(/\/$/, "");

const DATA_STORES: { match: RegExp; port: number; redis?: boolean }[] = [
  { match: /^(?:redis|valkey)$/, port: 6379, redis: true },
  { match: /^(?:redis|valkey|keydb)\b/, port: 6379 },
  { match: /^(?:mongo)\b/, port: 27017 },
  { match: /^(?:memcached)\b/, port: 11211 },
  { match: /^(?:rabbitmq)\b/, port: 5672 },
];

const imageName = (image: string): string => image.replace(/^.*\//, "").replace(/[:@].*$/, "").toLowerCase();
const isPostgres = (image: string): boolean => /^(?:postgres|postgis|timescaledb|pgvector)$/.test(imageName(image)) || /^(?:bitnami\/)?postgresql?[:@]?/.test(image) || imageName(image) === "postgresql";
const isMysql = (image: string): boolean => /^(?:mysql|mysql-server|mariadb|percona|percona-server)$/.test(imageName(image));
/** What a compose file adds for the developer: a mailbox, a page to look at the database. */
const isDevTool = (image: string): boolean => /^(?:mailpit|mailhog|mailcatcher|maildev|mailer|adminer|pgadmin4?|phpmyadmin|redis-commander|redisinsight|mongo-express|selenium|standalone-chrom\w*|dozzle)$/.test(imageName(image));
const engineOf = (image: string | undefined): ManagedEngine | undefined => (image === undefined ? undefined : isPostgres(image) ? "postgres" : isMysql(image) ? "mysql" : undefined);

/** The services of a compose file; `variables` receives those it gives each, one a line, as an example file has them. */
function composeDrafts(services: readonly ComposeService[], taken: Set<string>, variables: Map<string, string>): ServiceDraft[] {
  const drafts: ServiceDraft[] = [];
  const databases = new Map<string, string>();
  for (const s of services) if (engineOf(s.image) !== undefined) databases.set(s.name, nameFor(databases.size === 0 ? "db" : s.name, taken));
  /** The databases whose name a service has in its variables: with a single one, that one. */
  const databasesOf = (s: ComposeService): string[] => {
    const named = [...databases].filter(([compose]) => Object.values(s.env).some((v) => new RegExp(`(?:^|[/@])${compose.replace(/[.]/g, "\\.")}(?:[:/]|$)`).test(v)));
    return (databases.size > 1 && named.length > 0 ? named : [...databases].slice(0, 1)).map(([, name]) => name);
  };
  for (const s of services) {
    const volumes = s.volumes.filter((v) => /^[A-Za-z0-9_.-]+:\//.test(v));
    const volumeNames = volumes.map((v) => v.slice(0, v.indexOf(":")));
    const engine = engineOf(s.image);
    if (engine !== undefined) {
      const what = /mariadb/i.test(s.image!) ? "MySQL, which reads the same SQL," : ENGINE_NAMES[engine];
      drafts.push(databaseDraft(databases.get(s.name)!, engine, `docker-compose runs ${s.image} as ${s.name}: ${what} is managed by the platform, with backups, instead of a container.`));
      continue;
    }
    const store = storeOf(s.image);
    const port = store?.port ?? s.ports[0];
    const built = s.build !== undefined;
    const context = built ? normalizeDir(s.build?.context ?? "") : "";
    const name = nameFor(s.name, taken);
    variables.set(name, Object.entries(s.env).map(([k, v]) => `${k}=${v}\n`).join(""));
    drafts.push({
      name,
      kind: "container",
      stack: built ? "compose-build" : "compose-image",
      why: built ? `docker-compose builds ${s.name} from ${context === "" ? "the repository root" : context}.` : `docker-compose runs the image ${s.image ?? "?"} as ${s.name}.`,
      dir: context,
      ...(built ? { build: { dockerfile: s.build?.dockerfile ?? "Dockerfile", ...(context === "" ? {} : { context }) } } : s.image !== undefined ? { image: s.image } : {}),
      run: {
        ...(store === undefined && port !== undefined ? { port, health: { path: "/" } } : {}),
        ...(store !== undefined ? { strategy: "replace" as const, order: "stop_first" as const, health: store.redis ? { exec: ["redis-cli", "ping"] } : { tcp: { port: store.port } } } : {}),
        ...(volumes.length > 0 ? { volumes } : {}),
      },
      needs: [],
      secrets: [],
      // A data store or a worker with no published port is not reached from outside.
      routed: store === undefined && s.ports.length > 0,
      ...(databases.size > 0 && store === undefined ? { usesDatabase: databasesOf(s) } : {}),
      ...(volumeNames.length > 0 ? { volumeNames } : {}),
    });
  }
  return drafts;
}

const storeOf = (image: string | undefined) => (image === undefined ? undefined : DATA_STORES.find((d) => d.match.test(imageName(image))));

/** Whether a service of a compose file is only there for the code that a developer runs next to it. */
const servesCode = (s: ComposeService): boolean => (s.build === undefined ? s.image !== undefined && (engineOf(s.image) !== undefined || storeOf(s.image) !== undefined || isDevTool(s.image)) : isSail(s));
/** The machine Laravel Sail makes to work in, from a Dockerfile that is not in the repository. */
const isSail = (s: ComposeService): boolean => s.build?.context?.includes("vendor/laravel/sail") === true;

// ---- Detection ----------------------------------------------------------------------------------------------------------------

const EXTENSION_KEYS = ["action", "browser_action", "page_action", "background", "content_scripts", "browser_specific_settings", "options_ui", "side_panel", "devtools_page"];

function isExtension(text: string | undefined): { firefox: boolean } | null {
  if (text === undefined) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null) return null;
    const o = raw as Record<string, unknown>;
    if (typeof o.manifest_version !== "number" || !EXTENSION_KEYS.some((k) => k in o)) return null;
    return { firefox: "browser_specific_settings" in o || "applications" in o };
  } catch {
    return null;
  }
}

/** The globs of a site made of plain files at the root of a directory: pages, assets and the folders that hold them. */
function staticGlobs(files: readonly string[], dir: string): string[] {
  const inside = files.filter((f) => (dir === "" ? true : f.startsWith(`${dir}/`))).map((f) => (dir === "" ? f : f.slice(dir.length + 1)));
  const globs = new Set<string>();
  for (const f of inside) {
    const first = f.split("/")[0];
    if (first.startsWith(".")) continue;
    if (!f.includes("/")) {
      const ext = /\.([A-Za-z0-9]+)$/.exec(f)?.[1]?.toLowerCase();
      if (ext !== undefined && ["html", "css", "js", "ico", "png", "svg", "jpg", "jpeg", "webp", "txt", "xml", "webmanifest"].includes(ext)) globs.add(`*.${ext}`);
    } else if (!SKIPPED_DIRS.has(first)) {
      globs.add(`${first}/**`);
    }
  }
  return [...globs].sort((a, b) => Number(a.includes("/")) - Number(b.includes("/")) || a.localeCompare(b));
}

/** How a program with no HTTP port runs: one at a time, judged by staying up. */
export const WORKER_RUN: NonNullable<ServiceDraft["run"]> = { strategy: "replace", order: "stop_first", health: { none: true, stable_after: "20s" }, restart: "unless-stopped" };

/** What a program with no HTTP port is: a job when it does its work and ends, a container when it keeps going. */
const alone = (ends: boolean): Pick<ServiceDraft, "kind" | "run" | "timeout" | "routed"> => (ends ? { kind: "job", timeout: SCRIPT_TIMEOUT, routed: false } : { kind: "container", run: WORKER_RUN, routed: false });

const noStart = (where: string): string => `${where}: nothing says how this Python project starts. Write build.start in the file, such as "gunicorn app:app --bind 0.0.0.0:$PORT".`;

interface RootFacts {
  dir: string;
  has: (name: string) => boolean;
  text: (name: string) => string | undefined;
}

function detectRoot(snapshot: RepoSnapshot, fileSet: ReadonlySet<string>, dir: string, taken: Set<string>, notes: string[], prismaMigrate: boolean, { bareScript = false, declared }: { bareScript?: boolean; declared?: ManagedEngine } = {}): ServiceDraft[] {
  const rootPkg = readPackage(snapshot.texts["package.json"]);
  const at = (name: string) => join(dir, name);
  const root: RootFacts = { dir, has: (n) => fileSet.has(at(n)), text: (n) => snapshot.texts[at(n)] };
  const source: SourceDir = { files: filesIn(snapshot.files, dir), text: root.text };
  const where = dir === "" ? "the repository root" : dir;
  const pkg = readPackage(root.text("package.json"));
  const toWorkIn = isWorkImage(root.text("Dockerfile")) && ["package.json", "go.mod", "composer.json", ...PYTHON_MANIFESTS].some((m) => root.has(m));
  const docker = root.has("Dockerfile") && !toWorkIn ? parseDockerfile(root.text("Dockerfile") ?? "") : null;
  const ext = isExtension(root.text("manifest.json"));
  const project = nodeProject(fileSet, dir, pkg, rootPkg);
  const { pm, workspace } = project;
  const monorepo = dir === "" && isWorkspaceRoot(fileSet, pkg);
  // The Dockerfile of a package of a monorepo that names the package is built from the root of the repository.
  const dockerText = root.text("Dockerfile") ?? "";
  const fromRoot = workspace !== undefined && (dockerText.includes("turbo prune") || dockerText.includes(dir));
  const dockerBuild = dir === "" ? { dockerfile: "Dockerfile" } : fromRoot ? { dockerfile: at("Dockerfile") } : { dockerfile: "Dockerfile", context: dir };
  const baseName = dir === "" ? "" : dir.split("/").pop()!;
  const named = (fallback: string) => nameFor(baseName === "" ? fallback : baseName, taken);

  // A browser extension: signed or zipped files published at a stable address.
  if (ext) {
    const hasBuild = pkg?.scripts.build !== undefined;
    const steps: Step[] = [];
    if (hasBuild) steps.push(buildStep(project, dir));
    if (ext.firefox) steps.push({ name: "sign", image: NODE_IMAGE, command: ["sh", "-c", `${dir === "" ? "" : `cd ${dir} && `}${pm.name === "npm" || pm.name === "bun" ? "npx" : pm.name} web-ext sign --channel=unlisted`], secrets: ["WEB_EXT_API_KEY", "WEB_EXT_API_SECRET"], retry: { attempts: 3, backoff: "30s" } });
    const artifacts = ext.firefox ? [join(dir, "web-ext-artifacts/*.xpi"), join(dir, "updates.json")] : [join(dir, "web-ext-artifacts/*.zip")];
    return [
      {
        name: named("extension"),
        kind: "files",
        stack: "extension",
        why: `manifest.json in ${where} is a browser extension${ext.firefox ? " for Firefox" : ""}: its packages are built on a release tag and published at a stable address.`,
        dir,
        steps,
        publish: [{ target: "local", from: artifacts }],
        keep: 20,
        onTag: "v*",
        needs: [],
        secrets: ext.firefox ? ["WEB_EXT_API_KEY", "WEB_EXT_API_SECRET"] : [],
        routed: true,
      },
    ];
  }

  // A bot: a gateway process with no route and no HTTP probe.
  const bot = pkg ? BOTS.find((b) => b.node.some((d) => pkg.deps.has(d))) : undefined;
  const isPython = bareScript || PYTHON_MANIFESTS.some(root.has);
  const pyDeps = PYTHON_MANIFESTS.map(root.text).filter((t) => t !== undefined).join("\n");
  const goMod = root.text("go.mod") ?? "";
  const pyBot = bot === undefined ? BOTS.find((b) => b.python.some((d) => pythonDepends(pyDeps, d))) : undefined;
  const goBot = bot === undefined && pyBot === undefined ? BOTS.find((b) => b.go.some((d) => goMod.includes(d))) : undefined;
  const found = bot ?? pyBot ?? goBot;
  const context = dir === "" ? {} : { context: dir };
  const pythonBuild = (app: { start?: string; build?: string }): NonNullable<ServiceDraft["build"]> => {
    const version = pythonVersion(source);
    return { preset: "python", ...(version === undefined ? {} : { python: version }), ...context, ...(app.build === undefined ? {} : { build_command: app.build }), ...(app.start === undefined ? {} : { start: app.start }) };
  };
  const goBuild = (program: { package?: string; start?: string }): NonNullable<ServiceDraft["build"]> => ({ preset: "go", ...context, ...(program.package === undefined ? {} : { build_command: `go build -o /out/app ${program.package}` }), ...(program.start === undefined ? {} : { start: program.start }) });
  if (found) {
    const python = pyBot === undefined ? undefined : pythonApp(source, pyDeps);
    const build = docker !== null ? dockerBuild : python ? pythonBuild(python) : goBot ? goBuild(goProgram(source)) : presetBuild("node", project, dir, { start: startOf(pkg!, source, pm) });
    if (docker === null && python !== undefined && python.start === undefined) notes.push(noStart(where));
    return [
      {
        name: named("bot"),
        kind: "container",
        stack: found.stack,
        why: `${bot ? "package.json" : goBot ? "go.mod" : "the Python requirements"} in ${where} depend${pyBot ? "" : "s"} on a ${found.type} library: a bot that connects out to ${found.type}, with no HTTP port.`,
        dir,
        build,
        run: WORKER_RUN,
        needs: [found.type],
        secrets: [],
        routed: false,
      },
    ];
  }

  // A server in Python or in Go, whose package.json only makes its style sheets or its scripts.
  const go = root.has("go.mod");
  const python = isPython && docker === null && !go ? pythonApp(source, pyDeps) : undefined;
  const program = go && docker === null ? goProgram(source) : undefined;
  const nodeServer = pkg !== null && (pkg.deps.has("next") || startsServer(pkg.scripts.start) || SERVER_FRAMEWORKS.some((d) => pkg.deps.has(d)));
  const php = nodeServer && !root.has("artisan") ? null : phpApp(source, exampleOf(snapshot), declared);
  if (php !== null) return phpDrafts(php, { where, dir, docker, dockerBuild, named, worker: (name) => nameFor(name, taken) }, notes);
  const leads = !nodeServer && (python?.framework !== undefined || (program !== undefined && program.source !== ""));
  if (leads && pkg?.scripts.build !== undefined) notes.push(`${where}: the build script of package.json is not run for a ${go ? "Go" : "Python"} server. Commit what it makes, or add a Dockerfile.`);

  // A package that the others of a monorepo import is not a service, whatever it is made with.
  if (pkg && !leads && !(workspace !== undefined && pkg.library && docker === null && pkg.scripts.start === undefined)) {
    const migrate = prismaMigrate ? { beforeActivate: [{ name: "migrate", command: ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"] }] } : {};
    const nextExport = pkg.deps.has("next") && exportsStatically(NEXT_CONFIGS.map(root.text).find((t) => t !== undefined));
    if (pkg.deps.has("next") && !nextExport) {
      const port = docker?.port ?? portFromScript(pkg.scripts.start) ?? 3000;
      return [
        {
          name: named("web"),
          kind: "container",
          stack: "nextjs",
          why: `package.json in ${where} depends on next: a server-rendered application.`,
          dir,
          build: docker !== null ? dockerBuild : presetBuild("nextjs", project, dir),
          run: { port, health: { path: "/" } },
          needs: [],
          secrets: [],
          routed: true,
          ...migrate,
        },
      ];
    }

    // A framework with a server of its own.
    const angular = pkg.deps.has("@angular/core") ? readAngular(root.text("angular.json")) : null;
    const kitAuto = pkg.deps.has("@sveltejs/adapter-auto") && !pkg.deps.has("@sveltejs/adapter-node") && !pkg.deps.has("@sveltejs/adapter-static");
    const generated = pkg.deps.has("nuxt") && /\bgenerate\b/.test(pkg.scripts.build ?? "");
    const routerSpa = pkg.deps.has("@react-router/dev") && /\bssr\s*:\s*false\b/.test(ROUTER_CONFIGS.map(root.text).find((t) => t !== undefined) ?? "");
    const server = generated || routerSpa ? undefined : kitAuto ? { stack: "sveltekit" as const, label: "SvelteKit", start: "node build" } : angular?.server !== undefined ? { stack: "angular" as const, label: "Angular, with a server", start: angular.server } : SERVERS.find((f) => pkg.deps.has(f.dep));
    if (server) {
      if (server.stack === "tanstack-start" && !pkg.deps.has("nitro") && docker === null) notes.push(`${where}: TanStack Start needs the Nitro plugin to make a server that runs on its own: install nitro and add nitro() to the plugins of vite.config before the first deploy.`);
      if (kitAuto && docker === null) notes.push(`${where}: SvelteKit's automatic adapter is told to make a Node.js server. To choose its version, install @sveltejs/adapter-node.`);
      return [
        {
          name: named("web"),
          kind: "container",
          stack: server.stack,
          why: `package.json in ${where} depends on ${server.label}: a server-rendered application.`,
          dir,
          // adapter-auto makes a Node.js server where it finds Google's build packs, and installs what that takes. Turborepo hides
          // the variables it was not told of.
          build: docker !== null ? dockerBuild : presetBuild("node", project, dir, { start: server.start, ...(kitAuto ? { build: `GCP_BUILDPACKS=1 ${buildOf(project)}${workspace?.turbo ? " --env-mode=loose" : ""}` } : {}) }),
          run: { port: docker?.port ?? 3000, health: docker?.healthcheck === true ? { docker: true } : { path: "/" } },
          needs: [],
          secrets: [],
          routed: true,
          ...migrate,
        },
      ];
    }

    // A static site: a generator or Vite builds files, nginx-free.
    const spa = angular ? { stack: "angular" as const, label: "Angular", out: angular.out } : routerSpa ? { stack: "react-router" as const, label: "React Router, without a server", out: "build/client" } : undefined;
    const generator = generated ? { label: "Nuxt, generated as files", out: ".output/public" } : nextExport ? { label: "Next.js (static export)", out: "out" } : GENERATORS.find((g) => pkg.deps.has(g.dep));
    // In a monorepo, Vite also builds libraries and runs tests: an application has a page.
    const vite = pkg.deps.has("vite") && !SERVER_FRAMEWORKS.some((d) => pkg.deps.has(d)) && !startsServer(pkg.scripts.start) && ((workspace === undefined && !monorepo) || root.has("index.html"));
    if (spa || generator || vite) {
      const out = (spa ?? generator)?.out ?? "dist";
      return [
        {
          name: named("web"),
          kind: "static",
          stack: spa?.stack ?? (generator ? "ssg" : "vite-spa"),
          why: spa ? `package.json in ${where} depends on ${spa.label}: a single-page application built to files in ${out}/.` : generator ? `package.json in ${where} depends on ${generator.label}: a site built to files in ${out}/.` : `package.json in ${where} depends on vite: a single-page application built to files in dist/.`,
          dir,
          beforeBuild: [buildStep(project, dir)],
          from: [join(dir, `${out}/**`)],
          serve: { tryFiles: generator && !spa ? ["{path}", "{path}.html", "{path}/index.html"] : ["{path}", "/index.html"] },
          needs: [],
          secrets: [],
          routed: true,
        },
      ];
    }
    const api = SERVER_FRAMEWORKS.find((d) => pkg.deps.has(d));
    const code = nodeSource(source);
    const serves = api !== undefined || docker !== null || /\blisten\s*\(|\bcreateServer\s*\(|\bserve\s*\(/.test(code);
    // A script is told from its source: a program that is built, or written elsewhere, is taken for a server.
    if (!serves && !monorepo && workspace === undefined && code.trim() !== "" && (pkg.scripts.start !== undefined || nodeStart(source, pkg.main, pkg.deps) !== undefined) && (pkg.scripts.start === undefined || startsServer(pkg.scripts.start))) {
      const ends = !keepsGoing(code);
      return [{ name: named(ends ? "script" : "worker"), stack: "node-api", why: `package.json in ${where}, with no server in its source: ${ends ? "a script that does its work and ends" : "a program that keeps running, with no HTTP port"}.`, dir, build: presetBuild("node", project, dir, { start: startOf(pkg, source, pm) }), needs: [], secrets: [], ...alone(ends) }];
    }
    if (serves || (pkg.scripts.start !== undefined && !monorepo)) {
      const port = docker?.port ?? portFromScript(pkg.scripts.start) ?? portOf(code) ?? 3000;
      if (pkg.deps.has("fastify") && docker === null && /\blisten\(/.test(code) && !/\bhost\s*:|0\.0\.0\.0/.test(code)) notes.push(`${where}: Fastify only answers its own machine unless it is told otherwise: write listen({ port, host: "0.0.0.0" }) before the first deploy.`);
      return [
        {
          name: named("api"),
          kind: "container",
          stack: "node-api",
          why: api ? `package.json in ${where} depends on ${api}: an HTTP server.` : docker !== null ? `${where} has a Dockerfile and a package.json.` : `package.json in ${where} has a start script.`,
          dir,
          build: docker !== null ? dockerBuild : presetBuild("node", project, dir, { start: startOf(pkg, source, pm) }),
          run: { port, health: docker?.healthcheck === true ? { docker: true } : probeOf(code, port) },
          needs: [],
          secrets: [],
          routed: true,
          ...migrate,
        },
      ];
    }
  }

  // A package of a repository in Python that nothing starts is one that the others import.
  if (python && dir !== "" && python.start === undefined) return [];
  if (python || program) {
    const secrets = (python?.requires ?? []).filter(isSecretName);
    const ends = (python ?? program!).ends;
    const web = (python ?? program!).web;
    const name = named(!web ? (ends ? "script" : "app") : go ? "api" : "web");
    const what = python?.framework ?? "Python";
    if (python && python.start === undefined) notes.push(noStart(where));
    if (python?.sqlite === true && !keptPaths(source).some((p) => !p.endsWith("/"))) notes.push(`${where}: this Django project keeps its data in a SQLite file that was not found in its settings. Name it in the files to keep, or each deployment starts it again from nothing.`);
    if (program !== undefined && program.others.length > 0) notes.push(`${where}: this Go module has other programs than the one proposed (${program.others.join(", ")}). Add a service for each one that has to run.`);
    if (!web) {
      return [{ name, stack: go ? "go" : "python", why: `${go ? "Go" : "Python"} in ${where}, with no web server that was recognised: ${ends ? "a script that does its work and ends" : "it keeps running, with no HTTP port"}.`, dir, build: python ? pythonBuild(python) : goBuild(program!), needs: [], secrets, ...alone(ends) }];
    }
    // The servers of Python are told their port; a program that opens it by itself says which.
    const port = (program === undefined ? python!.port : portOf(program.source)) ?? (go ? 8080 : 8000);
    return [
      {
        name,
        kind: "container",
        stack: go ? "go" : "python",
        why: python ? `Python in ${where}: ${what === "Python" ? "a program that answers HTTP" : `a server made with ${what}`}.` : `go.mod in ${where}: an HTTP server written in Go.`,
        dir,
        build: python ? pythonBuild(python) : goBuild(program!),
        run: { port, health: python ? (python.health === null ? { tcp: { port } } : { path: python.health }) : probeOf(program!.source, port) },
        needs: [],
        secrets,
        routed: true,
        ...(python?.migrate === undefined ? {} : { beforeActivate: [{ name: "migrate", command: ["sh", "-c", python.migrate] }] }),
      },
    ];
  }

  // A Dockerfile alone: a container built from it.
  if (docker !== null) {
    return [
      {
        name: named(go ? "api" : "app"),
        kind: "container",
        stack: go ? "go" : isPython ? "python" : "dockerfile",
        why: `${where} has a Dockerfile${docker.port === null ? "" : ` that exposes ${docker.port}`}.`,
        dir,
        build: dockerBuild,
        run: { port: docker.port ?? 8080, health: docker.healthcheck ? { docker: true } : { path: "/" } },
        needs: [],
        secrets: [],
        routed: true,
      },
    ];
  }

  // Plain files: an index.html with no tooling.
  if (root.has("index.html")) {
    return [
      {
        name: named("site"),
        kind: "static",
        stack: "static-site",
        why: `index.html in ${where} and no build tooling: a static site served as it is.`,
        dir,
        from: staticGlobs(snapshot.files, dir).map((g) => join(dir, g)),
        serve: { tryFiles: ["{path}", "{path}.html", "{path}/index.html"] },
        needs: [],
        secrets: [],
        routed: true,
      },
    ];
  }
  return [];
}

/** The services of a PHP project: its pages, and what runs next to them. */
function phpDrafts(php: PhpApp, at: { where: string; dir: string; docker: DockerfileFacts | null; dockerBuild: NonNullable<ServiceDraft["build"]>; named: (fallback: string) => string; worker: (name: string) => string }, notes: string[]): ServiceDraft[] {
  const { where, dir, docker } = at;
  const label = { laravel: "a Laravel application", symfony: "a Symfony application", php: "a website in PHP" }[php.stack];
  const build = (start: string | undefined): NonNullable<ServiceDraft["build"]> => (docker !== null ? at.dockerBuild : { preset: "php", ...(php.version === undefined ? {} : { php: php.version }), ...(dir === "" ? {} : { context: dir }), ...(start === undefined ? {} : { start }) });
  const port = docker?.port ?? 8080;
  const shared = { dir, needs: [], ...(Object.keys(php.env).length === 0 ? {} : { env: php.env }) };
  notes.push(...php.notes.map((n) => `${where}: ${n}`));
  return [
    {
      ...shared,
      name: at.named("web"),
      kind: "container",
      stack: php.stack,
      why: `${php.stack === "laravel" ? "artisan" : php.stack === "symfony" ? "symfony.lock" : "index.php"} in ${where}: ${label}.`,
      build: build(php.start),
      run: { port, health: docker?.healthcheck === true ? { docker: true } : php.health === null ? { tcp: { port } } : { path: php.health } },
      ...(docker === null && php.kept.length > 0 ? { kept: php.kept } : {}),
      secrets: [...php.secrets],
      routed: true,
      ...(php.migrate === undefined ? {} : { beforeActivate: [{ name: "migrate", command: php.migrate }] }),
    },
    // An image of the repository's own Dockerfile has a command of its own.
    ...(docker !== null ? [] : php.workers).map((w): ServiceDraft => ({ ...shared, name: at.worker(w.name), kind: "container", stack: php.stack, why: w.why, build: build(w.start), run: WORKER_RUN, secrets: [...php.secrets], routed: false })),
  ];
}

/** The PHP application of a directory, when it is one. */
function phpOf(snapshot: RepoSnapshot, dir: string): PhpApp | null {
  const read = (name: string) => snapshot.texts[join(dir, name)];
  if (["composer.json", "bootstrap/app.php", "index.php", "public/index.php"].every((f) => read(f) === undefined)) return null;
  const files = filesIn(snapshot.files, dir);
  return isPhp(new Set(files)) ? phpApp({ files, text: read }, exampleOf(snapshot)) : null;
}

/** Whether a file list names a path (a directory counts when a file is under it). */
const hasPath = (files: readonly string[], path: string): boolean => files.some((f) => f === path || f.startsWith(`${path}/`));

const dependenciesOf = (snapshot: RepoSnapshot, dir: string): Dependencies => {
  const read = (name: string) => snapshot.texts[join(dir, name)];
  return { node: readPackage(read("package.json"))?.deps, python: PYTHON_MANIFESTS.map((m) => read(m) ?? "").join("\n"), go: read("go.mod"), php: phpOf(snapshot, dir)?.engine };
};

const exampleOf = (snapshot: RepoSnapshot): string | undefined => ENV_EXAMPLES.map((n) => snapshot.texts[n]).find((t) => t !== undefined);

/** The source files that were read under a directory. */
const sourcesOf = (snapshot: RepoSnapshot, dir: string): string[] =>
  Object.entries(snapshot.texts)
    .filter(([path]) => (dir === "" || path.startsWith(`${dir}/`)) && /\.(?:[mc]?[jt]s|py|go|php)$/.test(path))
    .map(([, text]) => text);

/** The engine of the database the code asks for: with the clients of two, that of the Prisma schema, else the one the example file names. */
function wantedEngine(snapshot: RepoSnapshot): ManagedEngine | undefined {
  const dirs = [...new Set(snapshot.files.map(dirOf))].map((d) => dependenciesOf(snapshot, d));
  const prisma = snapshot.texts["prisma/schema.prisma"];
  const wanted = (["postgres", "mysql"] as const).filter((e) => dirs.some((d) => wantsEngine(e, d, prisma)));
  if (wanted.length < 2) return wanted[0];
  const none: Dependencies = { node: undefined, python: "", go: undefined };
  const example = exampleOf(snapshot) ?? "";
  return wanted.find((e) => wantsEngine(e, none, prisma)) ?? (/mysql|mariadb/i.test(example) && !/postgres/i.test(example) ? "mysql" : "postgres");
}

/** Gives each program the address of its database, in the variables where it looks for it. `variables` are those a compose file gives. */
function giveDatabase(services: ServiceDraft[], snapshot: RepoSnapshot, variables: ReadonlyMap<string, string>, notes: string[]): void {
  const prisma = snapshot.texts["prisma/schema.prisma"];
  for (const s of services) {
    const database = services.find((d) => d.kind === "database" && d.name === s.usesDatabase?.[0]);
    if (database === undefined) continue;
    const engine = database.engine ?? "postgres";
    const built = s.build !== undefined;
    const example = [variables.get(s.name), built ? exampleOf(snapshot) : undefined].filter((t) => t !== undefined).join("\n");
    const sources = built ? [...sourcesOf(snapshot, s.dir), ...(prisma !== undefined && s.dir === "" ? [prisma] : [])] : [];
    const deps = dependenciesOf(snapshot, s.dir);
    // Go opens a MySQL with a form of its own, unless the example shows that the program reads a URL.
    const dsn = built && engine === "mysql" && deps.go !== undefined && !/=\s*["']?mysql:\/\//m.test(example);
    const laravel = s.stack === "laravel";
    const env = laravel ? [LARAVEL_DATABASE] : databaseEnv(engine, sources, example, dsn);
    if (env.length > 0 && !(env.length === 1 && env[0] === DATABASE_VARIABLE)) s.databaseEnv = env;
    else if (env.length === 0 && dsn) s.databaseEnv = [{ dsn: DATABASE_VARIABLE }];
    const scheme = built ? databaseScheme(engine, deps.python, example) : undefined;
    if (scheme !== undefined) s.databaseScheme = scheme;
    if (env.length === 0 && (engine === "mysql" || deps.php === engine) && s.stack !== "symfony" && built && wantsEngine(engine, deps, undefined)) notes.push(`${s.name}: it depends on a ${ENGINE_NAMES[engine]} client, but no variable for its address was found in the files read. It receives ${DATABASE_VARIABLE}: the code has to read it, not localhost.`);
    const given = new Set(s.databaseEnv === undefined ? [DATABASE_VARIABLE] : variablesOf(s.databaseEnv));
    s.secrets = s.secrets.filter((n) => !given.has(n) && !(engine === "mysql" && /(?:MYSQL|MARIADB|DB)_ROOT_PASSWORD$/.test(n)));
  }
}

/** The Redis of a service that depends on a client of one: that of the compose file, else one that is added. */
function giveRedis(services: ServiceDraft[], snapshot: RepoSnapshot, taken: Set<string>, notes: string[]): void {
  const users = services.filter((s) => {
    if (s.build === undefined || (s.kind !== "container" && s.kind !== "job")) return false;
    const { node, python, go } = dependenciesOf(snapshot, s.dir);
    return wantsRedis(node, python, go) || phpOf(snapshot, s.dir)?.redis === true;
  });
  if (users.length === 0) return;
  let redis = services.find((s) => s.image !== undefined && /^(?:redis|valkey)$/.test(imageName(s.image)));
  if (redis === undefined) {
    redis = redisDraft(nameFor("redis", taken));
    services.push(redis);
  }
  const { name } = redis;
  for (const s of users) {
    const env = s.stack === "laravel" ? [LARAVEL_REDIS] : redisEnv(sourcesOf(snapshot, s.dir), exampleOf(snapshot));
    if (env.length === 0) notes.push(`${s.name}: it depends on a Redis client, but no variable for its address was found in the files read. It receives ${REDIS_VARIABLE}: the code has to read it, not localhost.`);
    s.usesServices = (env.length > 0 ? env : [REDIS_VARIABLE]).map((e) => ({ service: name, env: e }));
  }
}

/** Adds to a service the files it writes and that a deployment must not erase. With a database server, a SQLite file is only for development. */
function findKept(s: ServiceDraft, snapshot: RepoSnapshot, database: boolean, notes: string[]): void {
  const source: SourceDir = { files: filesIn(snapshot.files, s.dir), text: (name) => snapshot.texts[join(s.dir, name)] };
  // A package of a monorepo is built from the root of the repository.
  const at = (path: string) => (s.build?.context === undefined ? join(s.dir, path) : path);
  const prisma = s.dir === "" ? prismaFile(snapshot.texts["prisma/schema.prisma"], exampleOf(snapshot)) : null;
  if (prisma?.fromEnv) s.env = { ...s.env, DATABASE_URL: `file:/app/${prisma.path}` };
  const kept = [...new Set([...(s.kept ?? []), ...keptPaths(source), ...(prisma ? [prisma.path] : [])])].filter((p) => !database || p.endsWith("/"));
  s.kept = undefined;
  if (kept.length === 0) return;
  s.kept = kept.map(at);
  const committed = kept.filter((p) => !p.endsWith("/") && source.files.includes(p));
  if (committed.length > 0) notes.push(`${committed.map((p) => join(s.dir, p)).join(", ")} is in the repository: the first deployment starts from that copy, and what you change in the repository later is not used. Take it out of the files to keep if the program only reads it.`);
}

/** What the repository is: the services of a proposed project, and what could not be told. */
export function detectStack(snapshot: RepoSnapshot): Detection {
  const fileSet = new Set(snapshot.files);
  const notes: string[] = [];
  const taken = new Set<string>();
  const compose = COMPOSE_NAMES.find((n) => fileSet.has(n));
  const composeText = compose === undefined ? undefined : snapshot.texts[compose];

  const variables = new Map<string, string>();
  let services: ServiceDraft[];
  const composed = composeText === undefined ? [] : readCompose(composeText);
  const { roots, omitted } = rootsOf(snapshot.files);
  const codeOf = (declared?: ManagedEngine) => roots.flatMap((dir) => detectRoot(snapshot, fileSet, dir, taken, notes, hasPath(snapshot.files, "prisma/migrations") && dir === "", { declared }));
  // A compose file with nothing but what the code needs next to it: the code is not one of its services.
  const beside = composed.length > 0 && composed.every(servesCode) ? composed.filter((s) => !isSail(s) && !isDevTool(s.image!) && !composed.some(isSail)) : null;
  const code = beside === null ? [] : codeOf(beside.map((s) => engineOf(s.image)).find((e) => e !== undefined));
  if (beside !== null && code.length > 0) {
    services = [...code, ...composeDrafts(beside, taken, variables)];
    notes.push(`${compose} only runs what the code needs on the machine of a developer: the code was read from the repository.`);
  } else if (composed.length > 0) {
    services = composeDrafts(composed, taken, variables);
    notes.push(`${compose} lists ${services.length} ${services.length === 1 ? "service" : "services"}: each became one, with its volumes. Variables written in the compose file are not copied: set them as secrets or edit the file.`);
  } else {
    services = codeOf();
    // Only a script, with nothing that lists what it needs.
    if (services.length === 0 && pythonScripts(snapshot.files).length > 0) services = detectRoot(snapshot, fileSet, "", taken, notes, false, { bareScript: true });
    if (omitted > 0) notes.push(`${omitted} more ${omitted === 1 ? "directory has" : "directories have"} a manifest and was not read: add its service in the file.`);
  }

  // A database: asked for by the code when no compose file already declares one.
  const engine = services.some((s) => s.kind === "database") ? undefined : wantedEngine(snapshot);
  if (engine !== undefined) {
    const name = ENGINE_NAMES[engine];
    services.push(databaseDraft(nameFor("db", taken), engine, `The code depends on a ${name} client: a managed ${name} with daily backups, whose address the services receive.`));
  }
  const database = services.find((s) => s.kind === "database");
  const secrets = ENV_EXAMPLES.flatMap((n) => secretNamesOf(snapshot.texts[n]));
  const unused = laravelUnused(exampleOf(snapshot));
  giveRedis(services, snapshot, taken, notes);
  const runs = (s: ServiceDraft) => s.kind === "container" || s.kind === "job";
  for (const s of services) {
    if (runs(s) && s.stack !== "compose-image" && s.build !== undefined && s.needs.length === 0 && s.stack !== "discord-bot") {
      // The Redis of the project has no password.
      s.secrets = [...new Set([...s.secrets, ...secrets.filter((n) => (s.usesServices === undefined || !n.startsWith("REDIS_")) && !(s.stack === "laravel" && unused(n)))])].sort();
    }
    if (database && runs(s) && s.build !== undefined && s.usesDatabase === undefined && s.stack !== "compose-image") s.usesDatabase = [database.name];
    if (runs(s) && s.build?.preset !== undefined) findKept(s, snapshot, database !== undefined, notes);
  }
  giveDatabase(services, snapshot, variables, notes);
  if (services.length === 0) notes.push("Nothing here says what to run: no Dockerfile, package.json, manifest.json, index.html, compose file or program was found. Choose what it is below, or write the file by hand.");
  return { services, notes };
}

/** What a repository that cannot be read is assumed to be: the operator names the stack. Each answer is a draft like a detected one. */
export const MANUAL_STACKS: { id: "web-image" | "static" | "bot" | "worker" | "python-script" | "node-script"; label: string; hint: string }[] = [
  { id: "web-image", label: "A web application with a Dockerfile", hint: "Built from the Dockerfile at the root and served on a port." },
  { id: "static", label: "A static site built to files", hint: "A build command, then a folder of files served as they are." },
  { id: "bot", label: "A bot", hint: "A process that connects out, with no route." },
  { id: "worker", label: "A worker", hint: "A container with no port and no route." },
  { id: "python-script", label: "A Python script", hint: "Runs main.py, at set times or when you start it. No Dockerfile needed." },
  { id: "node-script", label: "A Node.js script", hint: "Runs index.js, at set times or when you start it. No Dockerfile needed." },
];

/** A draft for a stack the operator named when the checkout could not be read. */
export function manualDraft(id: (typeof MANUAL_STACKS)[number]["id"], name: string): ServiceDraft {
  const base = { name, dir: "", needs: [], secrets: [] };
  switch (id) {
    case "web-image":
      return { ...base, kind: "container", stack: "dockerfile", why: "Chosen by hand: a container built from the Dockerfile at the root.", build: { dockerfile: "Dockerfile" }, run: { port: 8080, health: { path: "/" } }, routed: true };
    case "static":
      return { ...base, kind: "static", stack: "vite-spa", why: "Chosen by hand: a site built to dist/.", beforeBuild: [{ name: "build", image: NODE_IMAGE, command: ["sh", "-c", "npm ci && npm run build"] }], from: ["dist/**"], serve: { tryFiles: ["{path}", "/index.html"] }, routed: true };
    case "bot":
      return { ...base, kind: "container", stack: "discord-bot", why: "Chosen by hand: a bot that connects out.", build: { dockerfile: "Dockerfile" }, run: WORKER_RUN, routed: false };
    case "worker":
      return { ...base, kind: "container", stack: "dockerfile", why: "Chosen by hand: a worker.", build: { dockerfile: "Dockerfile" }, run: { strategy: "replace", order: "stop_first", health: { none: true, stable_after: "20s" } }, routed: false };
    case "python-script":
      return { ...base, stack: "python", why: "Chosen by hand: a script in Python.", build: { preset: "python", start: "python main.py" }, ...alone(true) };
    case "node-script":
      return { ...base, stack: "node-api", why: "Chosen by hand: a script for Node.js.", build: { preset: "node", start: "node index.js" }, ...alone(true) };
  }
}
