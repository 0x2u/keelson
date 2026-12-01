import { describe, expect, it } from "vitest";
import { draftOf, emptyDraft, messagesByField, messagesOfRefusal, submission, type Draft } from "@/lib/connection-form-core";
import { typeNamed } from "./connection-types";

const draft = (over: Partial<Draft> = {}): Draft => ({ ...emptyDraft(), ...over });

describe("a draft of a typed connection", () => {
  const telegram = typeNamed("telegram");

  it("sends the plain fields and the secrets apart, trimming the plain ones and dropping the empty", () => {
    const s = submission(telegram, draft({ name: "ops", values: { chat_id: " 42 ", api_url: "", token: "123:abc" } }), "create");
    expect(s).toEqual({ ok: true, fields: { chat_id: "42" }, secrets: { token: "123:abc" } });
  });

  it("asks for the name, every required field and every required secret when creating, all at once", () => {
    const s = submission(telegram, draft({ name: "Bad Name" }), "create");
    expect(s.ok).toBe(false);
    if (s.ok) return;
    expect(s.issues.map((i) => i.field).sort()).toEqual(["chat_id", "name", "token"]);
  });

  it("keeps the secrets it holds when editing: an empty secret is not sent and not required", () => {
    const s = submission(telegram, draft({ name: "ops", values: { chat_id: "7" } }), "edit");
    expect(s).toEqual({ ok: true, fields: { chat_id: "7" }, secrets: {} });
  });

  it("does not check the name when editing: it cannot change", () => {
    expect(submission(telegram, draft({ name: "", values: { chat_id: "7" } }), "edit").ok).toBe(true);
  });

  it("sends a replaced secret as it was typed, spaces included, and refuses a secret made of spaces as empty", () => {
    expect(submission(telegram, draft({ name: "ops", values: { chat_id: "7", token: " a b " } }), "edit")).toMatchObject({ ok: true, secrets: { token: " a b " } });
    expect(submission(telegram, draft({ name: "ops", values: { chat_id: "7", token: "   " } }), "edit")).toMatchObject({ ok: true, secrets: {} });
  });

  it("starts an edit from what is stored: plain fields filled, secrets empty", () => {
    expect(draftOf({ name: "ops", fields: { chat_id: "42" }, secretNames: ["token"] }, telegram)).toEqual({ name: "ops", values: { chat_id: "42" }, rows: [] });
  });
});

describe("a draft of a variables connection", () => {
  const variables = typeNamed("variables");

  it("splits the rows into plain values and secrets", () => {
    const s = submission(
      variables,
      draft({ name: "shared", rows: [{ key: "REGION", value: "eu", secret: false, stored: false }, { key: "API_KEY", value: "k", secret: true, stored: false }, { key: "", value: "", secret: false, stored: false }] }),
      "create",
    );
    expect(s).toEqual({ ok: true, fields: { REGION: "eu" }, secrets: { API_KEY: "k" } });
  });

  it("keeps a stored secret whose value was left empty", () => {
    const s = submission(variables, draft({ rows: [{ key: "API_KEY", value: "", secret: true, stored: true }, { key: "A", value: "1", secret: false, stored: false }] }), "edit");
    expect(s).toEqual({ ok: true, fields: { A: "1" }, secrets: {} });
  });

  it("refuses a new secret without a value, a duplicate key, a bad name and no variable at all", () => {
    expect(submission(variables, draft({ name: "x", rows: [{ key: "K", value: "", secret: true, stored: false }] }), "create").ok).toBe(false);
    expect(submission(variables, draft({ name: "x", rows: [{ key: "K", value: "1", secret: false, stored: false }, { key: "K", value: "2", secret: true, stored: false }] }), "create")).toMatchObject({ ok: false, issues: [{ field: "K" }] });
    expect(submission(variables, draft({ name: "x", rows: [{ key: "bad-name", value: "1", secret: false, stored: false }] }), "create")).toMatchObject({ ok: false, issues: [{ field: "bad-name" }] });
    expect(submission(variables, draft({ name: "x" }), "create")).toMatchObject({ ok: false, issues: [{ field: "", message: "Add at least one variable." }] });
  });

  it("lists stored secrets and plain values together, sorted, when editing", () => {
    const d = draftOf({ name: "shared", fields: { REGION: "eu" }, secretNames: ["API_KEY"] }, variables);
    expect(d.rows).toEqual([{ key: "API_KEY", value: "", secret: true, stored: true }, { key: "REGION", value: "eu", secret: false, stored: false }]);
  });
});

describe("a draft of a token", () => {
  it("is one secret value", () => {
    expect(submission(typeNamed("token"), draft({ name: "t", values: { value: "abc" } }), "create")).toEqual({ ok: true, fields: {}, secrets: { value: "abc" } });
    expect(submission(typeNamed("token"), draft({ name: "t" }), "create").ok).toBe(false);
  });
});

describe("messages", () => {
  it("keeps the first message of each field", () => {
    expect(messagesByField([{ field: "a", message: "one" }, { field: "a", message: "two" }, { field: "", message: "whole" }])).toEqual({ a: "one", "": "whole" });
    expect(messagesOfRefusal([{ path: "chat_id", message: "bad" }])).toEqual({ chat_id: "bad" });
  });
});
