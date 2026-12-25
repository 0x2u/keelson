import { describe, expect, it } from "vitest";
import type { ConnectionView } from "@/contract/types";
import {
  connectionRows,
  connectionsForSlot,
  describeTest,
  foreignConnections,
  formModel,
  labelOf,
  missingOf,
  nameIssues,
  serverBlock,
  serverState,
  splitConnectionRef,
  typesForSlot,
  userOf,
  usersSentence,
  validateFields,
  validateSecrets,
  type StoredConnection,
} from "@/lib/connections-core";
import { CONNECTION_TYPES, typeNamed } from "./connection-types";

const stored = (over: Partial<StoredConnection> = {}): StoredConnection => ({
  id: "c1",
  type: "telegram",
  name: "ops",
  scope: "agent",
  fields: { chat_id: "42" },
  secretNames: ["token"],
  assigned: ["s1"],
  createdAt: 1,
  updatedAt: 2,
  ...over,
});

const view = (over: Partial<ConnectionView> = {}): ConnectionView => ({ name: "telegram/ops", type: "telegram", defined: true, fields: { chat_id: "42" }, secrets_set: ["token"], missing: [], fingerprint: "fp", used_by: [], ...over });

describe("names", () => {
  it("splits a reference into type and name, and refuses what is not one", () => {
    expect(splitConnectionRef("telegram/ops")).toEqual({ type: "telegram", name: "ops" });
    expect(splitConnectionRef("s3/backups-eu_1")).toEqual({ type: "s3", name: "backups-eu_1" });
    for (const bad of ["telegram", "Telegram/ops", "telegram/Ops", "telegram/", "/ops", "telegram/a/b", "1x/ops"]) expect(splitConnectionRef(bad), bad).toBeNull();
  });

  it("holds a name to the agent's name pattern", () => {
    expect(nameIssues("ops")).toEqual([]);
    expect(nameIssues("Ops")).toHaveLength(1);
    expect(nameIssues("")).toHaveLength(1);
    expect(nameIssues("a".repeat(64))).toHaveLength(1);
    expect(nameIssues("-x")).toHaveLength(1);
  });
});

describe("the form of a type", () => {
  it("is derived from the registry: labels, kinds, secrets last, the variable a field becomes", () => {
    const m = formModel(typeNamed("telegram"));
    expect(m.free).toBeNull();
    expect(m.fields.map((f) => f.name)).toEqual(["chat_id", "api_url", "thread_id", "token"]);
    expect(m.fields.map((f) => f.input)).toEqual(["text", "url", "number", "secret"]);
    expect(m.fields[0]).toMatchObject({ label: "Chat id", required: true, secret: false });
    expect(m.fields[3]).toMatchObject({ secret: true, required: true, env: "TELEGRAM_BOT_TOKEN" });
  });

  it("maps each kind to its input", () => {
    expect(formModel(typeNamed("smtp")).fields.find((f) => f.name === "port")?.input).toBe("number");
    expect(formModel(typeNamed("heartbeat")).fields.find((f) => f.name === "every")?.input).toBe("duration");
    const bool = formModel({ name: "x", summary: "", scope: "agent", probe: false, slots: [], fields: [{ name: "on", secret: false, required: false, kind: "bool" }] });
    expect(bool.fields[0].input).toBe("checkbox");
  });

  it("adds the form of a type that appears later without any code: nothing names the type", () => {
    const m = formModel({ name: "matrix", summary: "a Matrix room", scope: "agent", probe: false, slots: ["notifications"], fields: [{ name: "homeserver", secret: false, required: true, kind: "url" }, { name: "access_token", secret: true, required: true, kind: "string" }] });
    expect(m.fields.map((f) => [f.name, f.input])).toEqual([["homeserver", "url"], ["access_token", "secret"]]);
  });

  it("gives the free types their own shape", () => {
    expect(formModel(typeNamed("variables"))).toMatchObject({ free: "variables", fields: [] });
    expect(formModel(typeNamed("token"))).toMatchObject({ free: "token", fields: [{ name: "value", secret: true, required: true }] });
  });

  it("writes a label as words", () => {
    expect(labelOf("access_key_id")).toBe("Access key id");
  });
});

describe("validating the non-secret half", () => {
  const telegram = typeNamed("telegram");

  it("accepts a complete one and asks for the required fields", () => {
    expect(validateFields(telegram, { chat_id: "42" })).toEqual([]);
    expect(validateFields(telegram, {})).toEqual([{ field: "chat_id", message: "Chat id is required." }]);
  });

  it("refuses unknown fields and secret fields in the plain half", () => {
    const issues = validateFields(telegram, { chat_id: "1", nope: "x", token: "t" });
    expect(issues.map((i) => i.field).sort()).toEqual(["nope", "token"]);
  });

  it("checks each kind as the agent does", () => {
    expect(validateFields(telegram, { chat_id: "1", api_url: "ftp://x" })).toHaveLength(1);
    expect(validateFields(telegram, { chat_id: "1", api_url: "https://api.example.com" })).toEqual([]);
    expect(validateFields(typeNamed("smtp"), { host: "h", port: "-1" })).toHaveLength(1);
    expect(validateFields(typeNamed("smtp"), { host: "h", port: "587" })).toEqual([]);
    expect(validateFields(typeNamed("heartbeat"), { url: "https://x.io", every: "5m" })).toEqual([]);
    expect(validateFields(typeNamed("heartbeat"), { url: "https://x.io", every: "1d12h" })).toEqual([]);
    expect(validateFields(typeNamed("heartbeat"), { url: "https://x.io", every: "soon" })).toHaveLength(1);
    expect(validateFields(typeNamed("heartbeat"), { url: "https://x.io", every: "0s" })).toHaveLength(1);
  });

  it("applies a pattern the registry gives", () => {
    const t = { name: "x", summary: "", scope: "agent" as const, probe: false, slots: [], fields: [{ name: "id", secret: false, required: true, kind: "string" as const, pattern: "^[0-9]+$" }] };
    expect(validateFields(t, { id: "12" })).toEqual([]);
    expect(validateFields(t, { id: "ab" })).toHaveLength(1);
  });

  it("holds the plain variables of a variables connection to variable names, and a token to nothing plain", () => {
    expect(validateFields(typeNamed("variables"), { REGION: "eu", bad: "x", EMPTY: "" }).map((i) => i.field).sort()).toEqual(["EMPTY", "bad"]);
    expect(validateFields(typeNamed("token"), {})).toEqual([]);
    expect(validateFields(typeNamed("token"), { A: "1" })).toHaveLength(1);
  });
});

describe("validating secrets", () => {
  const telegram = typeNamed("telegram");

  it("requires every required secret on the first write and none on a rotation", () => {
    expect(validateSecrets(telegram, {}, true)).toEqual([{ field: "token", message: "Token is required." }]);
    expect(validateSecrets(telegram, {}, false)).toEqual([]);
    expect(validateSecrets(telegram, { token: "abc" }, true)).toEqual([]);
  });

  it("refuses a plain field, an unknown one, an empty one and a NUL", () => {
    expect(validateSecrets(telegram, { chat_id: "1" }, false)).toHaveLength(1);
    expect(validateSecrets(telegram, { zzz: "1" }, false)).toHaveLength(1);
    expect(validateSecrets(telegram, { token: "" }, false)).toHaveLength(1);
    expect(validateSecrets(telegram, { token: "a\0b" }, false)).toHaveLength(1);
  });

  it("leaves an optional secret optional", () => {
    expect(validateSecrets(typeNamed("webhook"), {}, true)).toEqual([]);
  });

  it("takes any variable name in a variables connection and one value in a token", () => {
    expect(validateSecrets(typeNamed("variables"), { API_KEY: "x" }, true)).toEqual([]);
    expect(validateSecrets(typeNamed("variables"), { "api-key": "x" }, true)).toHaveLength(1);
    expect(validateSecrets(typeNamed("token"), { value: "x" }, true)).toEqual([]);
    expect(validateSecrets(typeNamed("token"), {}, true)).toHaveLength(1);
    expect(validateSecrets(typeNamed("token"), { other: "x" }, false)).toHaveLength(1);
  });
});

describe("what is missing", () => {
  it("lists the required fields that have no value", () => {
    expect(missingOf(typeNamed("telegram"), {}, [])).toEqual(["chat_id", "token"]);
    expect(missingOf(typeNamed("telegram"), { chat_id: "1" }, ["token"])).toEqual([]);
    expect(missingOf(typeNamed("token"), {}, [])).toEqual(["value"]);
    expect(missingOf(typeNamed("variables"), {}, [])).toEqual([]);
  });
});

describe("the block a server's file gets", () => {
  it("holds the type and the plain fields and never a secret", () => {
    expect(serverBlock(typeNamed("telegram"), { chat_id: "42", api_url: "" }, ["token"])).toEqual({ type: "telegram", chat_id: "42" });
  });

  it("lists the secret keys and the plain values of a variables connection", () => {
    expect(serverBlock(typeNamed("variables"), { REGION: "eu", A: "1" }, ["TOKEN", "KEY"])).toEqual({ type: "variables", keys: ["KEY", "TOKEN"], values: { A: "1", REGION: "eu" } });
    expect(serverBlock(typeNamed("variables"), {}, [])).toEqual({ type: "variables" });
  });

  it("is the type alone for a token", () => {
    expect(serverBlock(typeNamed("token"), {}, ["value"])).toEqual({ type: "token" });
  });
});

describe("the state of a connection on a server", () => {
  const v = view();
  it("is current when the fingerprint is the one the dashboard computes", () => {
    expect(serverState({ reachable: true, view: v, expected: "fp" })).toBe("current");
  });
  it("is stale when the server holds other secrets", () => {
    expect(serverState({ reachable: true, view: v, expected: "other" })).toBe("stale");
  });
  it("is absent when the server holds none, or does not know the connection", () => {
    expect(serverState({ reachable: true, view: undefined, expected: "fp" })).toBe("absent");
    expect(serverState({ reachable: true, view: view({ secrets_set: [], fingerprint: undefined }), expected: "fp" })).toBe("absent");
  });
  it("is unknown when the server does not answer", () => {
    expect(serverState({ reachable: false, view: undefined, expected: "fp" })).toBe("unknown");
  });
  it("has nothing to fingerprint for a connection without secrets: defined is current", () => {
    expect(serverState({ reachable: true, view: view({ secrets_set: [], fingerprint: undefined, defined: true }), expected: undefined })).toBe("current");
    expect(serverState({ reachable: true, view: undefined, expected: undefined })).toBe("absent");
  });
});

describe("who uses a connection", () => {
  const server = { id: "s1", name: "vps-1" };
  it("tells a service, a project and a server apart by the empty parts of the reference", () => {
    expect(userOf(server, { project: "shop", service: "web", env: "production" })).toMatchObject({ kind: "service", label: "shop/web@production" });
    expect(userOf(server, { project: "shop", service: "", env: "" })).toMatchObject({ kind: "project", label: "project shop" });
    expect(userOf(server, { project: "", service: "", env: "" })).toMatchObject({ kind: "server", label: "server vps-1" });
  });

  it("makes a sentence of the first few", () => {
    const users = Array.from({ length: 7 }, (_, i) => userOf(server, { project: "p", service: `s${i}`, env: "production" }));
    expect(usersSentence(users.slice(0, 2))).toBe("p/s0@production (vps-1), p/s1@production (vps-1)");
    expect(usersSentence(users)).toContain("and 2 more");
  });
});

describe("the rows of the page", () => {
  const servers = [{ id: "s1", name: "vps-1" }, { id: "s2", name: "vps-2" }];
  const presences = (c: StoredConnection) =>
    c.assigned.map((id) => ({
      ...(servers.find((s) => s.id === id) as { id: string; name: string }),
      reachable: id !== "s2",
      view: id === "s1" ? view({ used_by: [{ project: "shop", service: "web", env: "production" }] }) : undefined,
      expected: "fp",
    }));

  it("joins the library with what each server reports: state per server, users, missing, last test", () => {
    const rows = connectionRows([stored({ assigned: ["s1", "s2"], lastTest: { at: 5, ok: true } })], CONNECTION_TYPES, presences);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ref: "telegram/ops", summary: "a Telegram bot and the chat it writes to", missing: [], testable: true, lastTest: { ok: true } });
    expect(rows[0].servers).toEqual([
      { id: "s1", name: "vps-1", state: "current", defined: true },
      { id: "s2", name: "vps-2", state: "unknown", defined: false },
    ]);
    expect(rows[0].usedBy.map((u) => u.label)).toEqual(["shop/web@production"]);
  });

  it("orders by type then name and marks a type the dashboard cannot test", () => {
    const rows = connectionRows([stored({ type: "s3", name: "b", fields: {}, secretNames: [], assigned: [] }), stored({ id: "c2", name: "a", assigned: [] }), stored({ id: "c3", name: "z", assigned: [] })], CONNECTION_TYPES, presences);
    expect(rows.map((r) => r.ref)).toEqual(["s3/b", "telegram/a", "telegram/z"]);
    expect(rows[0].testable).toBe(false);
    expect(rows[0].missing).toEqual(["access_key_id", "bucket", "secret_access_key"]);
  });
});

describe("connections the library does not know", () => {
  it("lists what servers hold that the library lacks, with where and who uses it", () => {
    const foreign = foreignConnections([stored()], [
      { id: "s1", name: "vps-1", views: [view(), view({ name: "s3/old", type: "s3", used_by: [{ project: "shop", service: "db", env: "production" }] })] },
      { id: "s2", name: "vps-2", views: [view({ name: "s3/old", type: "s3" })] },
    ]);
    expect(foreign).toEqual([{ ref: "s3/old", type: "s3", servers: [{ id: "s1", name: "vps-1" }, { id: "s2", name: "vps-2" }], usedBy: [expect.objectContaining({ label: "shop/db@production" })] }]);
  });
});

describe("pickers", () => {
  it("offers the types a slot accepts", () => {
    expect(typesForSlot(CONNECTION_TYPES, "notifications").map((t) => t.name)).toEqual(["telegram", "slack_webhook", "webhook", "heartbeat", "smtp"]);
    expect(typesForSlot(CONNECTION_TYPES, "backup_destination").map((t) => t.name)).toEqual(["s3"]);
    expect(typesForSlot(CONNECTION_TYPES, "nothing")).toEqual([]);
  });

  it("offers the connections of those types that reach the server the file belongs to", () => {
    const library = [stored(), stored({ id: "c2", name: "other", assigned: ["s2"] }), stored({ id: "c3", type: "s3", name: "b", assigned: ["s1"] })];
    expect(connectionsForSlot(library, CONNECTION_TYPES, "notifications", "s1").map((c) => `${c.type}/${c.name}`)).toEqual(["telegram/ops"]);
    expect(connectionsForSlot(library, CONNECTION_TYPES, "notifications").map((c) => c.name)).toEqual(["ops", "other"]);
  });

  it("offers a dashboard connection for the slots it fills whatever the server", () => {
    const gh = stored({ id: "g", type: "github", name: "me", scope: "dashboard", assigned: [] });
    expect(connectionsForSlot([gh], CONNECTION_TYPES, "source", "s1")).toHaveLength(1);
  });
});

describe("the last test", () => {
  it("says what happened", () => {
    expect(describeTest(undefined)).toBe("Never tested");
    expect(describeTest({ at: 1, ok: true })).toBe("Passed");
    expect(describeTest({ at: 1, ok: false, reason: "rejected" })).toBe("Test was rejected");
    expect(describeTest({ at: 1, ok: false })).toBe("Test failed");
  });
});
