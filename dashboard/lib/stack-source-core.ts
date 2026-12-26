import { storageFiles } from "@/lib/kept-files-core";
import { isPhp, phpFiles } from "@/lib/php-app-core";

// What the source of a repository says of how a program starts: the file that starts it, the port it listens on, the page
// that tells it is up. Read by the detection (lib/stack-detect-core.ts) from the text of a few files. Pure, and a guess: a
// program that hides its port in a configuration of its own is one the operator completes.

/** A directory of the repository, as the detection reads it: its files by the path inside it, and the text of those read. */
export interface SourceDir {
  files: readonly string[];
  text: (path: string) => string | undefined;
}

const has = (dir: SourceDir, path: string): boolean => dir.files.includes(path);

// ---- The files that are worth reading -----------------------------------------------------------------------------------

/** The files a Node.js server is usually written in, the likeliest first. */
const NODE_ENTRIES = ["index", "server", "app", "main"].flatMap((n) => [`${n}.js`, `${n}.mjs`, `${n}.cjs`, `${n}.ts`]).flatMap((f) => [f, `src/${f}`]);

/** The programs at the root of a directory that has none of the usual names: a script is called after what it does. */
const rootPrograms = (files: readonly string[], ext: RegExp, not: RegExp): string[] => files.filter((f) => !f.includes("/") && ext.test(f) && !not.test(f)).sort();

/** The files a Node.js program is written in: those with a usual name, else the others of the root. */
function nodeFiles(files: readonly string[]): string[] {
  const present = new Set(files);
  const bun = present.has("bun.lock") || present.has("bun.lockb");
  const usual = [...NODE_ENTRIES, ...(bun ? ["index.tsx", "src/index.tsx"] : [])].filter((f) => present.has(f));
  return (usual.length > 0 ? usual : rootPrograms(files, /\.(?:js|mjs|cjs|ts)$/, /^\.|\.d\.ts$|\.(?:config|test|spec)\.|^(?:gulpfile|gruntfile|jest|setup)/i)).slice(0, 4);
}

const PYTHON_NAMES = ["main", "app", "asgi", "wsgi", "server", "api", "run", "bot", "streamlit_app", "home", "__init__", "__main__"];
/** Folders whose Python files are not the program. */
const NOT_PROGRAM = /(?:^|\/)(?:\.[^/]*|tests?|docs?|examples?|scripts|migrations|node_modules|venv|site-packages|vendor)\//;

/** The Python files that may start the project, the shallowest and the likeliest first. */
function pythonFiles(files: readonly string[]): string[] {
  const rank = (path: string): number => {
    const name = path.slice(path.lastIndexOf("/") + 1, -3).toLowerCase();
    return PYTHON_NAMES.indexOf(name) + (path.split("/").length - 1) * PYTHON_NAMES.length;
  };
  const usual = files
    .filter((f) => f.endsWith(".py") && f.split("/").length <= 3 && !NOT_PROGRAM.test(f) && PYTHON_NAMES.includes(f.slice(f.lastIndexOf("/") + 1, -3).toLowerCase()))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return usual.length > 0 ? usual : pythonScripts(files);
}

/** The scripts at the root whose name says nothing: neither the parts of a program, nor what packages and tests it. */
export const pythonScripts = (files: readonly string[]): string[] => rootPrograms(files, /\.py$/, /^(?:setup|conftest|noxfile|tasks|settings|config|constants|utils|helpers|models|test_.*|.*_test)\.py$/);

const DJANGO_SETTINGS = /^[^/]+\/settings(?:\/(?:base|common|production))?\.py$/;

/** The programs of a Go module: the one at its root, then those of cmd/. */
const goMains = (files: readonly string[]): string[] => files.filter((f) => f === "main.go" || /^cmd\/(?:[^/]+\/)?main\.go$/.test(f)).sort((a, b) => Number(a !== "main.go") - Number(b !== "main.go") || a.localeCompare(b));

/** The most files of source read for one directory. */
const MAX_SOURCES = 10;

/** The files of source to read, for a directory that has these files (paths inside it). */
export function sourceFiles(files: readonly string[]): string[] {
  const present = new Set(files);
  if (isPhp(present)) {
    // A Node.js server may have a page of PHP next to it: its own source is read as well.
    return [...new Set([...phpFiles(files), ...(present.has("package.json") && !present.has("artisan") && !present.has("symfony.lock") ? nodeFiles(files) : [])])];
  }
  const storage = storageFiles(files);
  if (present.has("go.mod")) return ["Procfile", ...goMains(files)].filter((f) => present.has(f)).slice(0, MAX_SOURCES).concat(storage.filter((f) => f.endsWith(".go")));
  if (isPython(present)) {
    return ["Procfile", ".python-version", "runtime.txt", "manage.py", ...(present.has("manage.py") ? files.filter((f) => DJANGO_SETTINGS.test(f)) : []), ...pythonFiles(files)].filter((f) => present.has(f)).slice(0, MAX_SOURCES).concat(storage.filter((f) => f.endsWith(".py"))).filter((f, i, all) => all.indexOf(f) === i);
  }
  if (present.has("package.json")) return [...new Set([...nodeFiles(files), ...storage.filter((f) => /\.[mc]?[jt]s$/.test(f))])];
  return present.has("Dockerfile") || present.has("index.html") ? [] : [...new Set([...pythonFiles(files).slice(0, MAX_SOURCES), ...storage.filter((f) => f.endsWith(".py"))])];
}

/** The files that list the dependencies of a Python project. */
export const PYTHON_MANIFESTS = ["requirements.txt", "pyproject.toml", "Pipfile"];

const isPython = (present: ReadonlySet<string>): boolean => PYTHON_MANIFESTS.some((m) => present.has(m));

// ---- What a server says of itself ---------------------------------------------------------------------------------------

/** The port a program listens on when nobody tells it another, null when its source does not say. */
export function portOf(source: string): number | null {
  const patterns = [
    // process.env.PORT || 4000, Number(process.env.PORT ?? "4000"), os.environ.get("PORT", 4000)
    /\bPORT["'\])\s]*(?:\|\||\?\?|,)\s*["'`]?:?(\d{2,5})\b/,
    // process.env.SERVER_PORT || 4000, but not REDIS_PORT or DB_PORT, which are those of something else
    /\b(?:APP|SERVER|API|WEB|HTTP|PUBLIC|LISTEN|NODE|BACKEND|EXPRESS|FLASK)_PORT["'\])\s]*(?:\|\||\?\?|,)\s*["'`]?:?(\d{2,5})\b/,
    // app.listen(4000), listen({ port: 4000 })
    /\blisten\(\s*(\d{2,5})\b/,
    /\blisten\(\s*\{[^}]*\bport\s*:\s*(\d{2,5})\b/,
    // const port = 4000, port := "4000"
    /\bport\b\s*:?=\s*["'`]?:?(\d{2,5})\b/i,
    // ("0.0.0.0", 4000)
    /["'](?:0\.0\.0\.0|localhost|127\.0\.0\.1)?["']\s*,\s*(\d{2,5})\b/,
    // ":4000", "0.0.0.0:4000"
    /["'`](?:0\.0\.0\.0|localhost|127\.0\.0\.1)?:(\d{2,5})["'`]/,
  ];
  for (const p of patterns) {
    const port = Number(p.exec(source)?.[1]);
    if (port >= 1 && port <= 65535) return port;
  }
  return null;
}

const ROUTE = String.raw`(?:\b(?:get|all|use|route|handle|handlefunc|get_api_route)\s*\(\s*|\burl:\s*|\bpath\s*:\s*)["'${"`"}](?:GET )?`;
const HEALTH_ROUTE = new RegExp(`${ROUTE}(/(?:api/|v1/)?(?:healthz?|health[-_]?check|livez|readyz|ping|status|up))["'\`]`, "i");
const HOME_ROUTE = new RegExp(`${ROUTE}/["'\`]`, "i");

/** The page to ask to know the program is up: the one made for that, else its home page, null when its source shows neither. */
export function healthPathOf(source: string): string | null {
  return HEALTH_ROUTE.exec(source)?.[1] ?? (HOME_ROUTE.test(source) ? "/" : null);
}

/** What to ask a program: its page, or, when it is not known to have one, that its port is open. An API has often no home page. */
export function probeOf(source: string, port: number): { path: string } | { tcp: { port: number } } {
  const path = healthPathOf(source);
  return path === null ? { tcp: { port } } : { path };
}

/** The command of the process `name` of a Procfile. */
function procfile(dir: SourceDir, name: string): string | undefined {
  return new RegExp(`^${name}\\s*:\\s*(.+)$`, "m").exec(dir.text("Procfile") ?? "")?.[1].trim();
}

/** What only a program that keeps going has in its source: a loop with no end, a timer, a queue, a schedule of its own. */
const KEEPS_GOING = [
  /\bwhile\s*\(?\s*(?:true|1)\s*\)?\s*[:{]|\bfor\s*\(\s*;\s*;\s*\)/i,
  /\bsetInterval\s*\(|\bnew\s+(?:Worker|CronJob)\s*\(|\b(?:cron\.schedule|scheduleJob)\s*\(|\.(?:subscribe|consume|watch)\s*\(/,
  /\b(?:run_forever|serve_forever|infinity_polling|run_polling|start_polling|run_pending|start_consuming)\s*\(|\bBlockingScheduler\b|\bKafkaConsumer\b|\bsignal\.pause\s*\(/,
  /\bfor\s*\{|\bselect\s*\{\s*\}|\bsignal\.Notify\s*\(|\btime\.(?:NewTicker|Tick)\s*\(/,
];

/** Whether a program stays up once started, as far as its source says; one that does not does its work and ends. */
export const keepsGoing = (source: string): boolean => KEEPS_GOING.some((p) => p.test(source));

// ---- Node.js ------------------------------------------------------------------------------------------------------------

/** The source of the files a Node.js server is usually written in. */
export const nodeSource = (dir: SourceDir): string => nodeFiles(dir.files).map(dir.text).filter((t) => t !== undefined).join("\n");

/** The command that starts a Node.js or Bun program whose package.json has no start script: `main` when it exists, else the usual file. */
export function nodeStart(dir: SourceDir, main: string | undefined, deps: ReadonlySet<string>, bun = false): string | undefined {
  const run = bun ? "bun" : "node";
  const named = main?.replace(/^\.\//, "");
  // `npm init` writes main: index.js whatever the file is called. A main that is built is not in the repository.
  if (named !== undefined && (has(dir, named) || /^(?:dist|build|lib|out)\//.test(named))) return `${run} ${named}`;
  const files = nodeFiles(dir.files);
  // Several files with no usual name: none of them says it is the program.
  const entry = files.length === 1 || NODE_ENTRIES.includes(files[0]) || files[0]?.endsWith("index.tsx") ? files[0] : undefined;
  if (entry === undefined) return named === undefined ? undefined : `${run} ${named}`;
  return entry.endsWith(".ts") && !bun && deps.has("tsx") ? `npx tsx ${entry}` : `${run} ${entry}`;
}

// ---- Python -------------------------------------------------------------------------------------------------------------

/** Whether a Python project depends on a package, from the text of its manifests. */
export function pythonDepends(manifests: string, dep: string): boolean {
  return new RegExp(`(^|[\\s"'])${dep.replace(/[-_.]/g, "[-_.]")}([\\s=<>~!\\[;,"']|$)`, "im").test(manifests);
}

/** The Python version a project asks for ("3.11"), undefined when the one of the preset (DefaultPresetPython in the agent) does. */
export function pythonVersion(dir: SourceDir, fallback = "3.12"): string | undefined {
  const pinned = /^\s*(?:cpython-|python-)?3\.(\d{1,2})/m.exec(dir.text(".python-version") ?? dir.text("runtime.txt") ?? "")?.[1] ?? /^python_version\s*=\s*["']3\.(\d{1,2})/m.exec(dir.text("Pipfile") ?? "")?.[1];
  if (pinned !== undefined) return `3.${pinned}`;
  const wanted = /^(?:requires-python|python)\s*=\s*["']([^"']+)["']/m.exec(dir.text("pyproject.toml") ?? "")?.[1] ?? "";
  const minor = Number(fallback.slice(2));
  const exact = /(?:~=|==)\s*3\.(\d{1,2})/.exec(wanted)?.[1];
  // "~=3.11" is 3.11 or any later 3: only "~=3.11.4" and "==3.11.*" hold the version.
  if (exact !== undefined && !/~=\s*3\.\d+\s*(?:,|$)/.test(wanted)) return `3.${exact}`;
  const least = Number(/(?:>=|\^|~=|~)\s*3\.(\d{1,2})/.exec(wanted)?.[1] ?? 0);
  const above = /<\s*3\.(\d{1,2})/.exec(wanted)?.[1];
  const most = above === undefined ? (/~\s*3\.\d/.test(wanted) ? least : Infinity) : Number(above) - 1;
  const chosen = Math.min(Math.max(minor, least), Math.max(most, least));
  return chosen === minor ? undefined : `3.${chosen}`;
}

/** How a Python project runs. */
export interface PythonApp {
  /** What it is made with, for the operator; undefined for a plain script. */
  framework?: string;
  /** undefined when nothing tells how it starts. */
  start?: string;
  /** What is run once the project is installed: a server it needs and does not list, the files Django gathers. */
  build?: string;
  /** The page to ask, null when none is known to answer. */
  health: string | null;
  /** The commands to run before a new version, when the data live outside of the container. */
  migrate?: string;
  /** It answers HTTP. */
  web: boolean;
  /** It does its work and ends. */
  ends: boolean;
  /** The port it opens by itself, when it is not told one. */
  port?: number;
  /** Its data are in a file of the container. */
  sqlite?: boolean;
  /** The variables it does not start without. */
  requires: string[];
}

const ASGI = ["FastAPI", "Starlette", "Litestar", "Quart"];
const APP = /^(\w+)(?:\s*:\s*[\w.]+)?\s*=\s*(?:\w+\.)*(FastAPI|Starlette|Litestar|Quart|Flask)\s*\(/m;
const MADE = /^(\w+)(?:\s*:\s*[\w.]+)?\s*=\s*(?:\w+\.)*(?:create|make|build|get|init)_app\s*\(/m;
const FACTORY = /^def\s+((?:create|make|build|get|init)_app)\s*\(/m;

/** The name a file is imported by. A src folder that is not a package itself is where the modules are. */
function moduleOf(dir: SourceDir, path: string): string {
  const inside = path.startsWith("src/") && !has(dir, "src/__init__.py") ? path.slice(4) : path;
  return inside.replace(/(?:\/__init__)?\.py$/, "").replaceAll("/", ".");
}

/** The command that serves an application (a function that makes it, with `factory`), and what installs the server when the project does not list it. */
function served(target: string, { asgi = false, factory = false }: { asgi?: boolean; factory?: boolean }, manifests: string): { start: string; build?: string } {
  const lists = (dep: string) => pythonDepends(manifests, dep);
  if (asgi) {
    const listed = lists("uvicorn") || /fastapi\[(?:all|standard)\]/i.test(manifests);
    return { start: `uvicorn ${target}${factory ? " --factory" : ""} --host 0.0.0.0 --port $PORT`, ...(listed ? {} : { build: "pip install uvicorn" }) };
  }
  return { start: `gunicorn ${factory ? `'${target}()'` : target} --bind 0.0.0.0:$PORT --threads 8`, ...(lists("gunicorn") ? {} : { build: "pip install gunicorn" }) };
}

/** The variables the source reads with no value to fall back on: os.environ["X"], and env("X") or config("X") of the usual libraries. */
function requiredBy(source: string): string[] {
  const names = [...source.matchAll(/\bos\.environ\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]|\b(?:env|config)(?:\.\w+)?\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g)].map((m) => m[1] ?? m[2]);
  return [...new Set(names)].sort();
}

/** The command that gathers the static files of a Django project, which reads its settings: nothing they ask for is there during a build. */
function collectStatic(settings: string): string | undefined {
  const at = /^([ \t]*)STATIC_ROOT\s*=/m.exec(settings);
  if (at === null) return undefined;
  const given = requiredBy(settings).map((name) => `${name}=${name.endsWith("DATABASE_URL") ? "sqlite://:memory:" : "build"} `);
  const command = `${given.join("")}python manage.py collectstatic --noinput`;
  // Set under a condition, it may not be set here: the application still runs without them.
  return at[1] !== "" ? `{ ${command} || true; }` : command;
}

/** What a Python project is and how it starts, from the text of its manifests and of its files. */
export function pythonApp(dir: SourceDir, manifests: string): PythonApp {
  const files = pythonFiles(dir.files);
  const texts = files.map((f) => ({ file: f, text: dir.text(f) ?? "" }));
  const all = texts.map((t) => t.text).join("\n");
  const requires = requiredBy(all);
  const web = procfile(dir, "web");
  const release = procfile(dir, "release");
  const asked = { ...(web === undefined ? {} : { start: web }), ...(release === undefined ? {} : { migrate: release }) };

  // Django names its settings in manage.py, and its application is next to them.
  const project = /DJANGO_SETTINGS_MODULE["']\s*,\s*["']([\w.]+?)\.settings\b/.exec(dir.text("manage.py") ?? "")?.[1];
  if (project !== undefined) {
    const settings = dir.files.filter((f) => DJANGO_SETTINGS.test(f)).map((f) => dir.text(f) ?? "").join("\n");
    const { start: serve, build } = served(`${project}.wsgi`, {}, manifests);
    const start = web ?? serve;
    const collect = collectStatic(settings);
    const sqlite = !["psycopg", "psycopg2", "psycopg2-binary", "mysqlclient", "pymysql"].some((d) => pythonDepends(manifests, d));
    const migrate = "python manage.py migrate --noinput";
    const builds = [web === undefined ? build : undefined, collect].filter((c) => c !== undefined).join(" && ");
    return {
      framework: "Django",
      start: sqlite ? `${migrate} && ${start}` : start,
      ...(builds === "" ? {} : { build: builds }),
      // It refuses the hosts it does not know, the address of the health check among them.
      health: null,
      // A file of the container is made by the container that reads it, not before it.
      ...(sqlite ? { sqlite } : { migrate: release ?? migrate }),
      web: true,
      ends: false,
      requires: requiredBy(settings),
    };
  }

  const kindOf = (text: string): string => /\b(FastAPI|Starlette|Litestar|Quart|Flask)\s*\(/.exec(text)?.[1] ?? /\b(FastAPI|Starlette|Litestar|Quart|Flask)\s*\(/.exec(all)?.[1] ?? "Flask";
  const found =
    first(texts, APP, (m) => ({ name: m[1], kind: m[2], factory: false })) ??
    first(texts, MADE, (m, text) => ({ name: m[1], kind: kindOf(text), factory: false })) ??
    first(texts, FACTORY, (m, text) => (/\b(?:FastAPI|Starlette|Litestar|Quart|Flask)\s*\(/.test(text) ? { name: m[1], kind: kindOf(text), factory: true } : null));
  if (found) {
    return { framework: found.kind, ...served(`${moduleOf(dir, found.file)}:${found.name}`, { asgi: ASGI.includes(found.kind), factory: found.factory }, manifests), health: healthPathOf(all), ...(web === undefined ? {} : { build: undefined }), ...asked, web: true, ends: false, requires };
  }

  const importing = (module: string): string | undefined => texts.find((t) => new RegExp(`^(?:import|from)\\s+${module}\\b`, "m").test(t.text))?.file;
  const streamlit = importing("streamlit");
  if (streamlit !== undefined) return { framework: "Streamlit", start: `streamlit run ${streamlit} --server.port $PORT --server.address 0.0.0.0 --server.headless true`, health: "/_stcore/health", ...asked, web: true, ends: false, requires };
  const gradio = importing("gradio");
  if (gradio !== undefined) return { framework: "Gradio", start: `GRADIO_SERVER_NAME=0.0.0.0 GRADIO_SERVER_PORT=$PORT python ${gradio}`, health: "/", ...asked, web: true, ends: false, requires };

  // A script: at the root, or a package that runs by itself.
  const scripts = files.filter((f) => !f.includes("/") && !/^(?:__init__|asgi|wsgi)\.py$/.test(f));
  const script = scripts.find((f) => PYTHON_NAMES.includes(f.slice(0, -3).toLowerCase())) ?? (scripts.length === 1 ? scripts[0] : scripts.find((f) => /^if\s+__name__\s*==/m.test(dir.text(f) ?? "")));
  const pack = files.find((f) => f.endsWith("/__main__.py"));
  const worker = procfile(dir, "worker");
  const start = worker ?? (script !== undefined ? `python ${script}` : pack !== undefined ? `python -m ${moduleOf(dir, pack.replace("/__main__.py", "/__init__.py"))}` : undefined);
  const listens = /\b(?:HTTPServer|TCPServer|make_server|web\.run_app|run_simple)\s*\(/.test(all);
  const port = portOf(all);
  return { ...(start === undefined ? {} : { start }), health: listens ? healthPathOf(all) : null, ...asked, web: web !== undefined || listens, ends: worker === undefined && all.trim() !== "" && !keepsGoing(all), requires, ...(listens && port !== null ? { port } : {}) };
}

function first<T>(texts: { file: string; text: string }[], pattern: RegExp, of: (m: RegExpExecArray, text: string) => T | null): (T & { file: string }) | null {
  for (const { file, text } of texts) {
    const m = pattern.exec(text);
    const value = m === null ? null : of(m, text);
    if (value !== null) return { ...value, file };
  }
  return null;
}

// ---- Go -----------------------------------------------------------------------------------------------------------------

/** The program of a Go module. */
export interface GoProgram {
  /** The package to build ("./cmd/api"), undefined for the root or when the build finds it alone. */
  package?: string;
  /** The other programs of the module. */
  others: string[];
  source: string;
  start?: string;
  /** It answers HTTP. */
  web: boolean;
  /** It does its work and ends. */
  ends: boolean;
}

/** Whether the program of a Go module answers HTTP: taken as said unless its main file is the whole of it, and serves nothing. */
function goServes(dir: SourceDir, source: string): boolean {
  const manifest = dir.text("go.mod") ?? "";
  const own = /^module\s+(\S+)/m.exec(manifest)?.[1];
  const whole = source.trim() !== "" && (own === undefined || !source.includes(`"${own}/`));
  return !whole || procfile(dir, "web") !== undefined || /\b(?:ListenAndServe(?:TLS)?|Serve|Listen)\s*\(/.test(source) || /\b(?:gin-gonic\/gin|labstack\/echo|gofiber\/fiber)\b/.test(manifest);
}

/** The program a Go module is deployed as: the one at its root, else the one of cmd/ named like a server, else the first. */
export function goProgram(dir: SourceDir): GoProgram {
  const mains = goMains(dir.files);
  const names = mains.map((f) => f.slice(0, -"/main.go".length));
  // Of a Procfile, the arguments: the program has another name there.
  const args = /^\S+\s+(.+)$/.exec(procfile(dir, "web") ?? "")?.[1];
  const more = args === undefined ? {} : { start: `app ${args}` };
  const of = (source: string) => {
    const web = goServes(dir, source);
    return { source, web, ends: !web && !keepsGoing(source), ...more };
  };
  if (mains.length === 0 || mains[0] === "main.go") return { others: [], ...of(dir.text("main.go") ?? "") };
  const named = /^module\s+(\S+)/m.exec(dir.text("go.mod") ?? "")?.[1].split("/").filter((p) => !/^v\d+$/.test(p)).pop();
  const last = (path: string) => path.split("/").pop()!;
  const chosen = names.find((n) => /^(?:server|api|web|http|app|serve|httpd)$/.test(last(n))) ?? names.find((n) => last(n) === named) ?? names[0];
  return { package: `./${chosen}`, others: names.filter((n) => n !== chosen).map((n) => `./${n}`), ...of(dir.text(`${chosen}/main.go`) ?? "") };
}
