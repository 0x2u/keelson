import { describe, expect, it } from "vitest";
import { keptBackups, keptPaths, parseKept, withKept } from "@/lib/kept-files-core";
import { renderProject } from "@/lib/project-file-core";
import { detectStack, wantedFiles, type ServiceDraft } from "@/lib/stack-detect-core";

const keep = (texts: Record<string, string>, more: string[] = []) => keptPaths({ files: [...Object.keys(texts), ...more], text: (p) => texts[p] });
const pkg = (deps: string[], scripts = { start: "node server.js" }) => JSON.stringify({ scripts, dependencies: Object.fromEntries(deps.map((d) => [d, "1"])) });

describe("the files a program writes, from its source", () => {
  it.each([
    ["better-sqlite3", "server.js", `import Database from "better-sqlite3"; const db = new Database("data.db")`, "data.db"],
    ["a folder next to the file", "src/db.js", `import sqlite3 from "sqlite3"; new sqlite3.Database(path.join(__dirname, "../data/app.sqlite"))`, "data/app.sqlite"],
    ["a variable, with its value elsewhere", "db.js", `const DATA = path.join(process.cwd(), "storage");\nconst db = new DatabaseSync(path.join(DATA, "app.db"));`, "storage/app.db"],
    ["the value without the variable", "server.ts", `const file = process.env.DB_PATH || "./data/app.db"; new DatabaseSync(file)`, "data/app.db"],
    ["sqlite3 of Python", "app.py", `con = sqlite3.connect("notes.db")`, "notes.db"],
    ["SQLAlchemy", "database.py", `engine = create_engine("sqlite:///./sql_app.db")`, "sql_app.db"],
    ["Flask-SQLAlchemy, which has a folder of its own", "app.py", `from flask_sqlalchemy import SQLAlchemy\napp.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///site.db"`, "instance/"],
    ["Flask, from the folder of the file", "app.py", `basedir = os.path.abspath(os.path.dirname(__file__))\nURI = "sqlite:///" + os.path.join(basedir, "data.sqlite")`, "data.sqlite"],
    ["Django", "shop/settings.py", `BASE_DIR = Path(__file__).resolve().parent.parent\nDATABASES = {"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": BASE_DIR / "db.sqlite3"}}`, "db.sqlite3"],
    ["Django, the older way", "shop/settings.py", `BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))\n# sqlite\nMEDIA_ROOT = os.path.join(BASE_DIR, "media")`, "media/"],
    ["Go", "main.go", `db, err := sql.Open("sqlite3", "./app.db")`, "app.db"],
    ["multer", "server.js", `const upload = multer({ dest: "uploads/" })`, "uploads/"],
    ["multer, with a storage", "server.js", `multer.diskStorage({ destination: (req, file, cb) => cb(null, "public/uploads"), filename })`, "public/uploads/"],
    ["Flask's upload folder", "app.py", `app.config["UPLOAD_FOLDER"] = "static/uploads"`, "static/uploads/"],
    ["a folder added to the one of the file", "server.js", `const uploadDir = __dirname + "/public/files";`, "public/files/"],
    ["Express's usual global", "src/middleware/upload.js", `multer.diskStorage({ destination: (req, file, cb) => { cb(null, __basedir + "/resources/uploads/"); } })`, "resources/uploads/"],
    ["a folder with a type", "server.ts", `const uploadDir: string = path.join(process.cwd(), "uploads");`, "uploads/"],
  ])("finds %s", (_, file, source, path) => {
    expect(keep({ [file]: source })).toEqual([path]);
  });

  it.each([
    ["in memory", "app.py", `sqlite3.connect(":memory:")`],
    ["outside of the project", "server.js", `new DatabaseSync("/var/lib/app/app.db"); const uploadDir = "../../uploads"`],
    ["in a place only the server knows", "server.js", `const db = new DatabaseSync(path.join(process.env.DATA_DIR, "app.db"))`],
    ["in a comment", "app.py", `# sqlite3.connect("old.db")`],
    ["named in a program that has no SQLite", "server.js", `res.sendFile("thumbs.db")`],
  ])("finds nothing %s", (_, file, source) => {
    expect(keep({ [file]: source })).toEqual([]);
  });

  it("keeps the folder once when it holds the file too", () => {
    expect(keep({ "server.js": `const uploadDir = "data"; const db = new DatabaseSync("data/app.db")` })).toEqual(["data/"]);
  });
});

describe("a new project whose program writes files", () => {
  const detect = (texts: Record<string, string>, more: string[] = []) => detectStack({ files: [...Object.keys(texts), ...more], texts });

  it("reads the files that say where the data are", () => {
    expect(wantedFiles(["package.json", "server.js", "src/lib/db.ts", "src/routes/users.ts", "test/db.ts"])).toEqual(["package.json", "server.js", "src/lib/db.ts"]);
  });

  it("has them found, and an API without any has none", () => {
    expect(detect({ "package.json": pkg(["express", "better-sqlite3"]), "server.js": "app.listen(3000)", "db.js": `new Database("app.db")` }).services[0].kept).toEqual(["app.db"]);
    expect(detect({ "package.json": pkg(["express"]), "server.js": "app.listen(3000)" }).services[0].kept).toBeUndefined();
  });

  it("leaves out a SQLite file when the code also has PostgreSQL, but not the uploads", () => {
    const d = detect({ "requirements.txt": "flask\npsycopg2-binary", "app.py": `app = Flask(__name__)\nurl = os.environ.get("DATABASE_URL", "sqlite:///dev.db")\nUPLOAD_FOLDER = "uploads"` });
    expect(d.services[0].kept).toEqual(["uploads/"]);
  });

  it("names them from the root of a monorepo, and from the folder of a service that is built alone", () => {
    const api = { "apps/api/package.json": pkg(["express"]), "apps/api/server.js": `app.listen(3000); multer({ dest: "uploads" })` };
    expect(detect({ "package.json": JSON.stringify({ workspaces: ["apps/*"] }), ...api }, ["package-lock.json"]).services[0].kept).toEqual(["apps/api/uploads/"]);
    expect(detect(api).services[0]).toMatchObject({ kept: ["uploads/"], build: { context: "apps/api" } });
  });

  it("says where the database of Prisma is, by its address in the image", () => {
    const schema = (url: string) => ({ "package.json": pkg(["express", "prisma"]), "server.js": "app.listen(3000)", "prisma/schema.prisma": `datasource db {\n  provider = "sqlite"\n  url = ${url}\n}` });
    expect(detect({ ...schema(`env("DATABASE_URL")`), ".env.example": `DATABASE_URL="file:./app.db"` }).services[0]).toMatchObject({ kept: ["prisma/app.db"], env: { DATABASE_URL: "file:/app/prisma/app.db" } });
    const written = detect(schema(`"file:../data/app.db"`)).services[0];
    expect(written.kept).toEqual(["data/app.db"]);
    expect(written.env).toBeUndefined();
  });

  it("warns of a database that is in the repository", () => {
    const d = detect({ "requirements.txt": "flask", "app.py": `app = Flask(__name__)\nsqlite3.connect("shop.db")` }, ["shop.db"]);
    expect(d.notes.join()).toContain("shop.db is in the repository");
  });
});

describe("what the project file says of them", () => {
  const web: ServiceDraft = { name: "web", kind: "container", stack: "python", why: "", dir: "", build: { preset: "python", start: "python app.py" }, run: { port: 8000, health: { path: "/" } }, needs: [], secrets: [], routed: true };
  const spec = { project: "shop", branch: "main", trigger: { kind: "auto" } as const, hosts: {}, connections: {} };

  it("puts them in a volume, never written by two versions at once, and saves them when there is a key", () => {
    const kept = withKept(web, ["app.db", "uploads/"]);
    const text = renderProject({ ...spec, services: [kept], backup: { recipients: ["age1x"], destinations: [] } });
    expect(text).toContain("keep: [app.db, uploads/]");
    expect(text).toContain('volumes: ["web-data:/data"]');
    expect(text).toContain("order: stop_first");
    expect(text).toContain("resources: {volumes: {web-data: {}}}");
    expect(text).toContain("  web-files:\n    kind: database\n    engine: volume\n    volume: web-data\n    backups: ");
    expect(renderProject({ ...spec, services: [kept] })).not.toContain("kind: database");
  });

  it("changes nothing of a service that writes none, of a job, and of an image with a Dockerfile", () => {
    expect(withKept(web, [])).toBe(web);
    const job: ServiceDraft = { ...web, kind: "job" };
    expect(withKept(job, ["app.db"])).toBe(job);
    const own: ServiceDraft = { ...web, build: { dockerfile: "Dockerfile" } };
    expect(withKept(own, ["app.db"])).toBe(own);
  });

  it("gives the backup a name that is free", () => {
    expect(keptBackups([withKept(web, ["a.db", "b.db"]), { ...web, name: "web-files" }]).map((b) => b.name)).toEqual(["web-files-2"]);
  });

  it("reads the paths as they are typed", () => {
    expect(parseKept(" ./uploads/, data/app.db  data/app.db,")).toEqual(["uploads/", "data/app.db"]);
  });
});
