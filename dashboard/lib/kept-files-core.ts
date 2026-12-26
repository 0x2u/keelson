import type { ServiceDraft } from "@/lib/stack-detect-core";
import type { SourceDir } from "@/lib/stack-source-core";

// The files a program writes and that a deployment must not erase: its SQLite database, the files its visitors send. Told from
// the source, as paths of the project (a folder ends with a slash), then written in the project file as `build.keep` and a
// volume. Pure, and a guess the operator can correct.

const inFolder = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** A path of the project without its "." and ".."; "" for its root, null when it leaves the project. */
function normal(path: string): string | null {
  if (path.startsWith("/")) return null;
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (out.pop() === undefined) return null;
  }
  // The agent takes no other character (model.Build.Keep).
  return out.every((p) => /^[A-Za-z0-9_.@+-]+$/.test(p)) ? out.join("/") : null;
}

const QUOTED = /(["'`])((?:(?!\1)[^\\\n])*)\1/g;
/** The names of the functions and the objects that an expression of a path is made of: any other name is a variable. */
const JOINERS = /^(?:path|os|join|resolve|filepath|Join|str|Path|abspath|dirname|realpath|parent|parents|normalize|process|cwd|getcwd|url|fileURLToPath)$/;

/**
 * The folder or the file an expression names, as a path of the project: "uploads", path.join(__dirname, "../uploads"),
 * os.path.join(BASE_DIR, "media"), Path(__file__).parent / "data". A variable is read where the same file gives it a value.
 * null when that cannot be told, "" for the root of the project.
 */
function pathOf(expression: string, file: string, text: string, depth = 0): string | null {
  // In `process.env.X || "uploads"` and environ.get("X", "uploads"), the value there is without the variable.
  const e = expression.replace(/^.*(?:\|\||\?\?)\s*/, "").replace(/^.*\b(?:environ\.get|getenv|config|env)\(\s*["'][A-Z][A-Z0-9_]*["']\s*,\s*/, "");
  const said = [...e.matchAll(QUOTED)].map((m) => m[2]);
  const around = e.replace(QUOTED, " ");
  let base = "";
  if (/\b(?:__basedir|appRoot|rootDir)\b/.test(around)) base = "";
  else if (/\b__dirname\b|\bimport\.meta\b|\broot_path\b/.test(around)) base = inFolder(file);
  else if (/\b__file__\b/.test(around)) {
    const up = (around.match(/\bdirname\b|\.parent\b/g) ?? []).length + Number(/\.parents\[(\d+)\]/.exec(around)?.[1] ?? -1) + 1;
    base = `${file}${"/..".repeat(up)}`;
  } else if (said.length === 0 || /\bjoin\b|\bresolve\b|\bJoin\b|[/+]/.test(around)) {
    const name = around.match(/[A-Za-z_]\w*/g)?.find((w) => !JOINERS.test(w));
    if (name !== undefined) {
      const given = depth < 2 ? new RegExp(`^[ \\t]*(?:export\\s+)?(?:const|let|var)?\\s*${name}\\b(?:\\s*:\\s*\\w+)?\\s*:?=\\s*(.+)$`, "m").exec(text)?.[1] : undefined;
      const value = given === undefined ? null : pathOf(given, file, text, depth + 1);
      if (value === null) return null;
      base = value;
    } else if (said.length === 0) return /\bcwd\b/.test(around) ? "" : null;
  }
  // __dirname + "/uploads" is a path in that folder.
  if (/\w\s*\+\s*$/.test(e.slice(0, e.search(/["'`]/))) && said[0]?.startsWith("/")) said[0] = said[0].slice(1);
  if (said.some((s) => s.startsWith("/") || s.includes("${"))) return null;
  return normal([base, ...said].filter((p) => p !== "").join("/"));
}

/** What comes before a value on its line, from where its expression starts. */
function leading(line: string): string {
  const join = Math.max(...["path.join(", "path.resolve(", "filepath.Join(", " join(", " resolve("].map((f) => line.lastIndexOf(f)));
  if (join >= 0) return line.slice(join);
  const slash = /[\w).]+(?:\s*\/\s*["'][^"']*["'])*\s*[/+]\s*$/.exec(line);
  return slash ? slash[0] : "";
}

const DATABASE_FILE = /(["'`])(?:sqlite(?:\+\w+)?:\/\/\/|sqlite:|file:)?([^"'`\s?*%{}()<>|:]+\.(?:db|db3|sqlite|sqlite3))(?:\?[^"'`]*)?\1/g;
/** Where a program is told to put what it receives: multer's `dest`, UPLOAD_FOLDER, MEDIA_ROOT, uploadDir. */
const FOLDERS = [
  /\b(?:UPLOADS?(?:_(?:FOLDER|DIR|DIRECTORY|PATH|ROOT))?|MEDIA_ROOT|uploads?(?:Dir|Folder|Path|Directory|_dir|_folder|_path))["'\]]*\s*(?::\s*\w+\s*)?:?=\s*([^;\n]+)/g,
  /\b(?:uploads?(?:Dir|Folder|Path|Directory))\s*:\s*([^,}\n]+(?:\([^)\n]*\))?)/g,
  /\bmulter\(\s*\{[^}]*\bdest\s*:\s*((?:[\w.]+\([^)\n]*\))|[^,}\n]+)/g,
  /\bdestination\s*:\s*(["'`][^"'`\n]+["'`])/g,
  /\bdestination\b[^;]*?\bcb\(\s*null\s*,\s*((?:[\w.]+\([^)\n]*\))|[^)\n]+)\)/g,
];

/** The names of the files that say where a program keeps its data, apart from the one that starts it. */
const STORAGE_NAME = /(?:^|\/)(?:(?:db|database)(?:[-_.]?(?:config|connection|pool))?|sqlite|mysql|mariadb|postgres(?:ql)?|pg|pool|connection|sequelize|knexfile|drizzle\.config|data-?source|ormconfig|env|storage|store|uploads?|multer|config|settings|redis|cache|queues?|celery|celeryconfig|celery_app)(?:\/index)?\.(?:js|mjs|cjs|ts|py|go)$/i;
const NOT_READ = /(?:^|\/)(?:\.[^/]*|tests?|docs?|examples?|migrations|node_modules|venv|site-packages|dist|build)\//;

/** The most of those files read for one directory. */
const MAX_STORAGE = 8;

/** The files to read, on top of the program itself, to know what it keeps. */
export const storageFiles = (files: readonly string[]): string[] =>
  files
    .filter((f) => STORAGE_NAME.test(f) && f.split("/").length <= 4 && !NOT_READ.test(f))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, MAX_STORAGE);

/** One path for all those inside it: the image makes a link of each. */
function outermost(paths: Iterable<string>): string[] {
  const all = [...new Set(paths)].sort();
  const bare = (p: string) => p.replace(/\/$/, "");
  return all.filter((p) => !all.some((o) => o !== p && (bare(p).startsWith(`${bare(o)}/`) || (bare(o) === bare(p) && o.endsWith("/")))));
}

/** The files and folders the source of a directory writes to, by their path inside it. */
export function keptPaths(dir: SourceDir): string[] {
  const kept: string[] = [];
  const read = dir.files.map((file) => ({ file, text: dir.text(file) ?? "" })).filter((f) => f.text !== "");
  // The library is often named in another file than the database: the list of dependencies, or the module that opens it.
  const sqlite = read.some((f) => /sqlite|\bDatabaseSync\b/i.test(f.text));
  for (const { file, text } of read) {
    if (!/\.(?:js|mjs|cjs|tsx?|py|go)$/.test(file)) continue;
    const code = text.replace(/^\s*(?:#|\/\/).*$/gm, "");
    if (sqlite) {
      for (const m of code.matchAll(DATABASE_FILE)) {
        // The name of Django's engine ends like a file.
        if (m[2].startsWith("django.")) continue;
        const line = code.slice(code.lastIndexOf("\n", m.index) + 1, m.index);
        const path = pathOf(`${leading(line)}"${m[2]}"`, file, code);
        // Flask-SQLAlchemy puts the file it is given by its name alone in `instance`.
        if (path) kept.push(/\bflask_sqlalchemy\b/.test(code) && m[0].includes("sqlite:///") && !path.includes("/") ? "instance/" : path);
      }
    }
    for (const pattern of FOLDERS) {
      for (const m of code.matchAll(pattern)) {
        const path = pathOf(m[1], file, code);
        if (path) kept.push(`${path}/`);
      }
    }
  }
  return outermost(kept);
}

/** The SQLite file of a Prisma schema, by its path in the project, and whether its address is read from DATABASE_URL. */
export function prismaFile(schema: string | undefined, example: string | undefined): { path: string; fromEnv: boolean } | null {
  if (schema === undefined || !/provider\s*=\s*"sqlite"/.test(schema)) return null;
  const written = /\burl\s*=\s*"file:([^"?]+)/.exec(schema)?.[1];
  const given = written ?? /^\s*DATABASE_URL\s*=\s*["']?file:([^"'?\s]+)/m.exec(example ?? "")?.[1] ?? "./dev.db";
  const path = given.startsWith("/") ? null : normal(`prisma/${given}`);
  return { path: path || "prisma/dev.db", fromEnv: written === undefined };
}

// ---- What the wizard makes of it ----------------------------------------------------------------------------------------

/** Where the image of a preset looks for the kept files (model.KeptDir in the agent). */
const KEPT_DIR = "/data";
const PROGRAMS: readonly (string | undefined)[] = ["nextjs", "node", "python", "go", "php"];

/** Whether the files of a service can be kept: a container whose image Keelson writes. */
export const canKeep = (s: ServiceDraft): boolean => s.kind === "container" && PROGRAMS.includes(s.build?.preset);

/** The paths typed in one field, separated by commas or spaces. */
export const parseKept = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((p) => p.replace(/^\.\//, "")).filter((p) => p !== ""))];

/**
 * The service with its files in a volume. It never runs twice at once then: two programs that write the same SQLite file
 * would lose what one of them writes.
 */
export function withKept(s: ServiceDraft, paths: readonly string[]): ServiceDraft {
  if (paths.length === 0 || !canKeep(s)) return s;
  const volume = `${s.name}-data`;
  return { ...s, build: { ...s.build, keep: [...paths] }, run: { ...s.run, strategy: "replace", order: "stop_first", volumes: [`${volume}:${KEPT_DIR}`] }, volumeNames: [volume] };
}

/** Whether a service has a volume whose files are worth a copy: the files a program keeps, the file a Redis writes. */
export const savesFiles = (s: ServiceDraft): boolean => s.volumeNames?.[0] !== undefined && ((s.build?.keep ?? []).length > 0 || s.stack === "redis");

/** What saves those files every night: the whole volume, where a SQLite file is copied as one consistent state. */
export function keptBackups(services: readonly ServiceDraft[]): { name: string; engine: "volume"; volume: string }[] {
  const taken = new Set(services.map((s) => s.name));
  return services.flatMap((s) => {
    const volume = s.volumeNames?.[0];
    if (!savesFiles(s) || volume === undefined) return [];
    let name = `${s.name}-files`;
    for (let n = 2; taken.has(name); n++) name = `${s.name}-files-${n}`;
    taken.add(name);
    return [{ name, engine: "volume" as const, volume }];
  });
}
