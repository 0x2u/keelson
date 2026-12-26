import { describe, expect, it } from "vitest";
import { renderProject } from "@/lib/project-file-core";
import { asksRunMode, runChoiceOf, withRunChoice } from "@/lib/run-mode-core";
import { detectStack, manualDraft, type RepoSnapshot, type ServiceDraft } from "@/lib/stack-detect-core";

const snap = (texts: Record<string, string>): RepoSnapshot => ({ files: Object.keys(texts), texts });
const only = (texts: Record<string, string>): ServiceDraft => {
  const d = detectStack(snap(texts));
  expect(d.services).toHaveLength(1);
  return d.services[0];
};
const node = (more: object) => JSON.stringify({ dependencies: { axios: "1" }, ...more });
const file = (s: ServiceDraft) => renderProject({ project: "x", branch: "main", trigger: { kind: "auto" }, services: [s], hosts: {}, connections: {} });

describe("a script of the repository", () => {
  it("is a job, whatever its file is called and with or without a list of dependencies", () => {
    expect(only({ "requirements.txt": "requests\n", "main.py": "print(1)\n" })).toMatchObject({ kind: "job", name: "script", build: { preset: "python", start: "python main.py" }, routed: false });
    expect(only({ "requirements.txt": "", "scrape.py": "print(1)\n", "test_scrape.py": "", "setup.py": "" })).toMatchObject({ kind: "job", build: { start: "python scrape.py" } });
    expect(only({ "README.md": "", "report.py": "print(1)\n" })).toMatchObject({ kind: "job", build: { preset: "python", start: "python report.py" } });
    expect(only({ "a.py": "def f(): ...\n", "z.py": "import a\nif __name__ == '__main__':\n  a.f()\n" }).build?.start).toBe("python z.py");
    expect(only({ "package.json": node({ main: "index.js" }), "index.js": "await sync()\n" })).toMatchObject({ kind: "job", build: { preset: "node", start: "node index.js" } });
    expect(only({ "package.json": node({ scripts: { start: "node scrape.js" } }), "scrape.js": "await sync()\n", "eslint.config.js": "" })).toMatchObject({ kind: "job", build: { preset: "node" } });
    expect(only({ "go.mod": "module x\n", "main.go": 'func main() { fmt.Println("done") }\n' })).toMatchObject({ kind: "job", build: { preset: "go" } });
  });

  it("is not one when it keeps going: a loop, a timer, a schedule of its own, a worker of a Procfile", () => {
    const kept: Record<string, string>[] = [
      { "package.json": node({ scripts: { start: "node index.js" } }), "index.js": "setInterval(sync, 60000)\n" },
      { "package.json": node({}), "index.js": 'cron.schedule("0 3 * * *", sync)\n' },
      { "requirements.txt": "schedule\n", "main.py": "while True:\n  schedule.run_pending()\n" },
      { "requirements.txt": "", "main.py": "print(1)\n", Procfile: "worker: python main.py\n" },
      { "go.mod": "module x\n", "main.go": "func main() { for { work() } }\n" },
    ];
    for (const texts of kept) expect(only(texts)).toMatchObject({ kind: "container", routed: false, run: { health: { none: true } } });
  });

  it("is not guessed where the source does not say: an API keeps its port", () => {
    expect(only({ "package.json": node({ scripts: { start: "node dist/main.js" } }) })).toMatchObject({ kind: "container", routed: true, run: { port: 3000 } });
    expect(only({ "package.json": node({}), "index.js": "http.createServer(h).listen(4000)\n" })).toMatchObject({ kind: "container", routed: true, run: { port: 4000 } });
    expect(only({ "go.mod": "module a.b/x\n", "main.go": 'import "a.b/x/server"\nfunc main() { server.Go() }\n' })).toMatchObject({ kind: "container", routed: true });
  });

  it("leaves alone a repository with a page or an application next to a stray file", () => {
    expect(only({ "index.html": "", "tool.py": "print(1)\n" }).kind).toBe("static");
    expect(detectStack(snap({ "lib.config.js": "", "package.json": node({}) })).services).toEqual([]);
  });

  it("reads the database and the secrets like any program", () => {
    const d = detectStack(snap({ "requirements.txt": "psycopg\n", "main.py": "print(1)\n", ".env.example": "API_TOKEN=\n" }));
    expect(d.services[0]).toMatchObject({ kind: "job", usesDatabase: ["db"], secrets: ["API_TOKEN"] });
  });
});

describe("how it runs", () => {
  const script = manualDraft("python-script", "script");

  it("writes a script on demand, then on a schedule in the operator's time", () => {
    expect(file(script)).toContain('  script:\n    kind: job\n    timeout: 15m\n    build: {preset: python, start: "python main.py"}\n    on: {push: {branches: [main]}}\n');
    const daily = withRunChoice(script, { mode: "schedule", schedule: " 30 7 * * * ", timezone: "Europe/Paris", start: "python report.py --all" });
    expect(file(daily)).toContain('    kind: job\n    schedule: "30 7 * * *"\n    timezone: Europe/Paris\n    timeout: 15m\n    build: {preset: python, start: "python report.py --all"}\n');
  });

  it("makes a script a worker or an API, and an API a script, from what was found each time", () => {
    expect(withRunChoice(script, { ...runChoiceOf(script), mode: "always" })).toMatchObject({ kind: "container", routed: false, run: { health: { none: true } } });
    expect(withRunChoice(script, { ...runChoiceOf(script), mode: "web" })).toMatchObject({ kind: "container", routed: true, run: { port: 8000, health: { tcp: { port: 8000 } } } });
    const api = only({ "package.json": node({ dependencies: { express: "4" } }), "index.js": "app.listen(4000)\n" });
    const job = withRunChoice({ ...api, beforeActivate: [{ name: "migrate", command: ["x"] }] }, { ...runChoiceOf(api), mode: "manual" });
    expect(job).toMatchObject({ kind: "job", routed: false });
    for (const key of ["run", "schedule", "beforeActivate"]) expect(job).not.toHaveProperty(key);
    expect(withRunChoice(api, runChoiceOf(api))).toEqual(api);
  });

  it("does not ask for a framework of websites, an image, nor a program that keeps files", () => {
    expect(asksRunMode(only({ "package.json": JSON.stringify({ dependencies: { next: "15" } }) }))).toBe(false);
    expect(asksRunMode({ ...script, build: undefined })).toBe(false);
    expect(asksRunMode({ ...manualDraft("worker", "w"), run: { volumes: ["data:/data"] } })).toBe(false);
  });
});
