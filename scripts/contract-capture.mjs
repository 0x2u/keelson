// What scripts/capture-contract.sh does once its agent runs: sets the secret of the project, deploys the service that serves
// (twice, the second time with a version that does not exist), runs the job, asks the agent for what the dashboard reads,
// makes the answers the same on every machine and every run, and writes them as pretty-printed JSON with sorted keys, one
// file per request, to OUT_DIR. index.json says which request each file answers: the dashboard's contract test finds the endpoint
// of contract/endpoints.ts that serves it and checks the file against that endpoint's type.
//
//   node scripts/contract-capture.mjs URL TOKEN_FILE SECRET_FILE WORK ADMIN_PORT OUT_DIR
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

const [url, tokenFile, secretFile, work, adminPort, outDir] = process.argv.slice(2);
const token = readFileSync(tokenFile, "utf8").trim();
const secret = readFileSync(secretFile, "utf8").trim();

const request = async (method, route, body) => {
  const headers = { "content-type": "application/json" };
  const payload = body === undefined ? "" : JSON.stringify(body);
  if (method === "GET") {
    headers.authorization = `Bearer ${token}`;
  } else {
    // What the dashboard sends for anything that changes or checks something: see agent/internal/api/signed.go.
    const ts = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(16).toString("hex");
    const digest = createHash("sha256").update(payload).digest("hex");
    headers["x-keelson-timestamp"] = String(ts);
    headers["x-keelson-nonce"] = nonce;
    headers["x-keelson-signature"] = createHmac("sha256", secret).update(`${ts}\n${nonce}\n${method}\n${route}\n${digest}`).digest("hex");
  }
  const res = await fetch(url + route, { method, headers, body: payload === "" ? undefined : payload });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${text}`);
  return text === "" ? undefined : JSON.parse(text);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ref = (project, service, env = "production") => encodeURIComponent(`${project}/${service}@${env}`);

// --- what the machine and the run decide ---------------------------------------------------------------------------

const paths = [...new Set([work, realpathSync(work)])];
// A time is one fixed instant, a valid one: the dashboard parses them, and tests read "now" relative to it.
const INSTANT = "2026-01-01T00:00:00Z";
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
// The ids the agent made during the run, in the order it made them: "<deployment-1>" is the same one on every machine.
const ids = new Map();
const known = (id, label) => {
  if (!ids.has(id)) ids.set(id, `<${label}-${[...ids.values()].filter((v) => v.startsWith(`<${label}-`)).length + 1}>`);
};

const scrubString = (s) => {
  for (const p of paths) s = s.split(p).join("/work");
  s = s.replaceAll(`127.0.0.1:${adminPort}`, "127.0.0.1:2019");
  if (TIME.test(s)) return INSTANT;
  for (const [id, label] of ids) s = s.split(id).join(label);
  // Random per run: the SHA-256 of a file's content (its paths are the run's).
  if (/^[0-9a-f]{64}$/.test(s)) return "<hash>";
  return s;
};

const scrub = (v) => {
  if (typeof v === "string") return scrubString(v);
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, scrub(v[k])]));
  return v;
};

// The host: a machine's name, its processors and its disk are its own.
const fixHost = (doc) => {
  doc.host.hostname = "host";
  doc.host.cpus = 4;
  // The engine's directory when the account can read it (a CI runner), "/" when it cannot (a laptop): the same fact to the dashboard.
  doc.host.disk.path = "/";
  doc.host.disk.total = 100_000_000_000;
  doc.host.disk.free = 40_000_000_000;
  return doc;
};

// The condition of the machine: its disk is its own (the memory comes from the fixed /proc, the rest from the empty folder the agent reads).
const fixHealth = (doc) => {
  for (const c of doc.checks) if (c.id === "disk") Object.assign(c, { status: "ok", detail: "60% of 93.1 GiB used (37.3 GiB free).", fix: undefined });
  return doc;
};

// The agent records the files it found at startup in no fixed order, so that a version's number is not the same from one run to
// the next: they are numbered by their place in the list, which is the same.
const renumber = (doc) => {
  doc.items.forEach((v, i) => { v.id = doc.items.length - i; });
  return doc;
};

// The host's history: its processors and the disk under the agent's data are the machine's own, and a run that crosses a bucket
// of time would hold a point more than another.
const fixHostHistory = (doc) => {
  doc.cpus = 4;
  doc.points = doc.points.slice(0, 1).map((p) => ({ ...p, disk_percent: 60, disk_percent_max: 60 }));
  return doc;
};

const one = (doc) => {
  doc.id = 1;
  return doc;
};

const index = {};
const capture = async (name, method, route, body, fix = (d) => d) => {
  const doc = await request(method, route, body);
  // The number of a version depends on how many files were written before it: the capture says "version 1" whichever it was.
  index[name] = scrubString(`${method} ${route}`).replace(/\/versions\/\d+$/, "/versions/1");
  writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(scrub(fix(doc)), null, 2) + "\n");
  return doc;
};

// --- the deployments and the run ------------------------------------------------------------------------------------

const settle = async (what, get, done) => {
  for (let i = 0; i < 300; i++) {
    const latest = await get();
    if (done(latest)) return latest;
    await sleep(100);
  }
  throw new Error(`${what} did not end`);
};

const deploy = async (service, tag, expected) => {
  const started = await request("POST", `/v2/services/${ref("blog", service)}/deployments`, { tag });
  known(started.id, "deployment");
  known(started.change_id, "change");
  const latest = await settle(`the deployment of ${service}:${tag}`, () => request("GET", `/v2/deployments/${started.id}`), (d) => !["pending", "running"].includes(d.status));
  if (latest.status !== expected) throw new Error(`the deployment of ${service}:${tag} ${latest.status}, expected ${expected}: ${latest.error ?? ""}`);
  return latest.id;
};

mkdirSync(outDir, { recursive: true });
await request("PUT", "/v2/secrets", { scope: "project:blog", set: { SESSION_SECRET: "contract-session-secret" } });
// One that works, then one that fails (the tag does not exist) while the first still serves.
const served = await deploy("web", "latest", "succeeded");
const failed = await deploy("web", "missing", "failed");

const run = await request("POST", `/v2/services/${ref("blog", "reindex")}/runs`, {});
known(run.id, "run");
await settle("the run of the job", async () => (await request("GET", `/v2/services/${ref("blog", "reindex")}/runs`)).items.find((r) => r.id === run.id), (r) => r && r.status !== "running");

// --- the capture ---------------------------------------------------------------------------------------------------

const web = ref("blog", "web");
const reads = [
  ["health", "/v2/health"],
  ["info", "/v2/info"],
  ["system", "/v2/system", fixHost],
  ["system-disk", "/v2/system/disk"],
  ["system-history", "/v2/system/history?range=24h", fixHostHistory],
  ["capabilities", "/v2/capabilities"],
  ["projects", "/v2/projects"],
  ["project-blog", "/v2/projects/blog"],
  ["project-blog-review", "/v2/projects/blog/review"],
  ["project-blog-config", "/v2/projects/blog/config"],
  ["project-blog-config-versions", "/v2/projects/blog/config/versions", renumber],
  ["project-blog-services", "/v2/projects/blog/services"],
  ["project-blog-environments", "/v2/projects/blog/environments"],
  ["project-blog-routes", "/v2/projects/blog/routes"],
  ["server-config", "/v2/server/config"],
  ["server-config-versions", "/v2/server/config/versions", renumber],
  ["service-web", `/v2/services/${web}`],
  ["service-web-availability", `/v2/services/${web}/availability`],
  ["service-web-logs-search", `/v2/services/${web}/logs/search`],
  ["service-web-logs-past", `/v2/services/${web}/logs/past`],
  ["service-web-stats", `/v2/services/${web}/stats?range=24h`],
  ["service-reindex", `/v2/services/${ref("blog", "reindex")}`],
  ["service-reindex-runs", `/v2/services/${ref("blog", "reindex")}/runs`],
  ["service-db", `/v2/services/${ref("blog", "db")}`],
  ["service-db-backups", `/v2/services/${ref("blog", "db")}/backups`],
  ["service-db-restore-tests", `/v2/services/${ref("blog", "db")}/restore-tests`],
  ["deployments", "/v2/deployments"],
  ["deployment-served", `/v2/deployments/${served}`],
  ["deployment-failed", `/v2/deployments/${failed}`],
  ["server-mysql", "/v2/server/mysql"],
  ["server-postgres", "/v2/server/postgres"],
  ["server-proxy", "/v2/server/proxy"],
  ["server-proxy-status", "/v2/server/proxy/status"],
  ["server-update", "/v2/server/update"],
  ["server-restart", "/v2/server/restart"],
  ["server-credentials", "/v2/server/credentials"],
  ["server-backups", "/v2/server/backups"],
  ["recovery-drill", "/v2/server/recovery-drill"],
  ["system-health", "/v2/system/health", fixHealth],
  ["system-images", "/v2/system/images"],
  ["system-image-updates", "/v2/system/image-updates"],
  ["traffic", "/v2/traffic?range=1h"],
  ["server-observed", "/v2/server/observed"],
  ["proofs", "/v2/proofs"],
  ["secrets", "/v2/secrets"],
  ["connections", "/v2/connections"],
  ["notifications-history", "/v2/notifications/history"],
  ["audit", "/v2/audit"],
  ["delivery", "/v2/delivery"],
];
for (const [name, route, fix] of reads) await capture(name, "GET", route, undefined, fix);
// One version of each file, as the history of an editor shows it. The highest id, not the first of the list: versions made in
// the same second have no stable order between them.
const newest = (items) => items.reduce((a, b) => (b.id > a.id ? b : a));
const projectVersion = newest((await request("GET", "/v2/projects/blog/config/versions")).items);
await capture("project-blog-config-version", "GET", `/v2/projects/blog/config/versions/${projectVersion.id}`, undefined, one);
const serverVersion = newest((await request("GET", "/v2/server/config/versions")).items);
await capture("server-config-version", "GET", `/v2/server/config/versions/${serverVersion.id}`, undefined, one);

// The files the agent runs, as the dashboard's editor sends them back for a check; and the same with a key that does not exist.
const { content: project } = await request("GET", "/v2/projects/blog/config");
await capture("project-blog-validate", "POST", "/v2/projects/blog/config/validate", { content: project });
await capture("project-blog-validate-invalid", "POST", "/v2/projects/blog/config/validate", { content: project + "colour: red\n" });
const { content: server } = await request("GET", "/v2/server/config");
await capture("server-validate", "POST", "/v2/server/config/validate", { content: server });
await capture("server-validate-invalid", "POST", "/v2/server/config/validate", { content: server + "colour: red\n" });

writeFileSync(path.join(outDir, "index.json"), JSON.stringify(Object.fromEntries(Object.keys(index).sort().map((k) => [k, index[k]])), null, 2) + "\n");
