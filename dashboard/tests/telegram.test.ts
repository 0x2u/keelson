import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Agent } from "undici";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentClient } from "@/lib/agent";
import { sqliteConnectionStore, type ConnectionStore } from "@/lib/connections-store";
import { openDatabase } from "@/lib/db";
import type { LibraryContext } from "@/lib/ops/connections";
import type { OpAuditEntry } from "@/lib/ops/context";
import { connectTelegram, SETUP_TTL_MS, startTelegram, telegramChats } from "@/lib/ops/telegram";
import { chatsOf, suggestName } from "@/lib/telegram-core";
import { CONNECTION_TYPES } from "./connection-types";
import { FakeAgent } from "./fake-agent";

const TOKEN = "123456789:AAFsecretsecretsecretsecret_TOKEN";

interface Call {
  method: string;
  body: Record<string, unknown>;
}

/** A Bot API in memory: what each method answers, and what it was asked. */
function bot(over: Partial<Record<"getMe" | "getUpdates" | "sendMessage", [number, unknown] | "down">> = {}) {
  const calls: Call[] = [];
  const answers = {
    getMe: [200, { ok: true, result: { id: 1, is_bot: true, first_name: "Shop alerts", username: "shop_alerts_bot" } }],
    getUpdates: [200, { ok: true, result: [{ update_id: 1, message: { chat: { id: 42, type: "private", first_name: "Ada", last_name: "L" } } }] }],
    sendMessage: [200, { ok: true, result: {} }],
    ...over,
  } as Record<string, [number, unknown] | "down">;
  const fetcher = (async (url: string, init: RequestInit) => {
    const at = new URL(url);
    expect(at.origin).toBe("https://api.telegram.org");
    const method = at.pathname.split("/")[2];
    calls.push({ method, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const answer = answers[method];
    // fetch's own errors quote the address, token included.
    if (answer === "down") throw new TypeError(`fetch failed ${url}`);
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  }) as unknown as typeof fetch;
  return { fetch: fetcher, calls };
}

const pool = new Agent();
const dir = mkdtempSync(path.join(tmpdir(), "keelson-telegram-"));
let agent: FakeAgent;
let store: ConnectionStore;
let audits: OpAuditEntry[];

beforeAll(async () => {
  agent = await FakeAgent.start({ name: "vps-1" });
});
afterAll(async () => {
  await pool.close();
  await agent.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  store = sqliteConnectionStore(openDatabase(path.join(dir, `${Math.random()}.db`)));
  agent.state.connections = [];
  agent.requests.length = 0;
  audits = [];
});

const ctx = (fetcher: typeof fetch): LibraryContext => ({
  store,
  types: CONNECTION_TYPES,
  servers: [{ id: "s1", name: "vps-1", agent: new AgentClient(agent.connection(), pool) }],
  actor: "dashboard",
  scope: "config",
  audit: (e) => audits.push(e),
  fetch: fetcher,
});

/** A token checked and its chats listed, ready for a choice. */
async function listed(tg: ReturnType<typeof bot>): Promise<string> {
  const started = await startTelegram({ fetch: tg.fetch }, TOKEN);
  if (!started.ok) throw new Error(started.error.message);
  const chats = await telegramChats({ fetch: tg.fetch }, started.value.id);
  if (!chats.ok) throw new Error(chats.error.message);
  return started.value.id;
}

describe("the simple Telegram setup", () => {
  it("names the bot, lists who wrote to it without consuming the messages, tests the chat and adds the connection", async () => {
    const tg = bot();
    const started = await startTelegram({ fetch: tg.fetch }, TOKEN);
    expect(started).toMatchObject({ ok: true, value: { bot: { username: "shop_alerts_bot", name: "Shop alerts" } } });
    const id = started.ok ? started.value.id : "";
    const chats = await telegramChats({ fetch: tg.fetch }, id);
    expect(chats).toEqual({ ok: true, value: { chats: [{ key: "42", chatId: "42", kind: "private", title: "Ada L" }] } });
    expect(tg.calls[1]).toEqual({ method: "getUpdates", body: { timeout: 0 } });

    const added = await connectTelegram(ctx(tg.fetch), { id, chat: "42", name: "shop_alerts", servers: ["s1"] });
    expect(added).toMatchObject({ ok: true, value: { connection: { fields: { chat_id: "42" }, secretNames: ["token"], assigned: ["s1"] }, servers: [{ ok: true }] } });
    expect(tg.calls.at(-1)).toMatchObject({ method: "sendMessage", body: { chat_id: "42" } });
    expect(store.secrets("telegram", "shop_alerts")).toEqual({ token: TOKEN });
    // The token went to the library and to the server, and to nothing the browser or the logs see.
    expect(JSON.stringify([started, chats, added, audits])).not.toContain("secretsecret");
    // Used once: the token is forgotten.
    expect(await telegramChats({ fetch: tg.fetch }, id)).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("writes into the topic that was chosen", async () => {
    const tg = bot({
      getUpdates: [200, { ok: true, result: [{ message: { chat: { id: -100, type: "supergroup", title: "Ops" }, is_topic_message: true, message_thread_id: 7, reply_to_message: { forum_topic_created: { name: "Alerts" } } } }] }],
    });
    const id = await listed(tg);
    const added = await connectTelegram(ctx(tg.fetch), { id, chat: "-100:7", name: "ops", servers: [] });
    expect(added).toMatchObject({ ok: true, value: { connection: { fields: { chat_id: "-100", thread_id: "7" } } } });
    expect(tg.calls.at(-1)?.body).toMatchObject({ chat_id: "-100", message_thread_id: 7 });
  });

  it("refuses what is not a token without calling anyone", async () => {
    const tg = bot();
    for (const token of ["", "nope", "123:../../x", `${TOKEN}/getMe`]) expect(await startTelegram({ fetch: tg.fetch }, token)).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(tg.calls).toEqual([]);
  });

  it.each([
    ["a token Telegram does not know", { getMe: [401, { ok: false, description: `Unauthorized ${TOKEN}` }] }, "invalid", "does not know this token"],
    ["no network", { getMe: "down" }, "unreachable", "Could not reach api.telegram.org"],
  ] as const)("says so for %s and never repeats the token", async (_, over, code, says) => {
    const r = await startTelegram({ fetch: bot(over as never).fetch }, TOKEN);
    expect(r).toMatchObject({ ok: false, error: { code, message: expect.stringContaining(says) as string } });
    expect(JSON.stringify(r)).not.toContain("secretsecret");
  });

  it.each([
    ["a webhook", "Conflict: can't use getUpdates method while webhook is active", "webhook"],
    ["another reader", "Conflict: terminated by other getUpdates request", "Another program"],
  ])("says what to do about %s, and changes nothing on the bot", async (_, description, says) => {
    const tg = bot({ getUpdates: [409, { ok: false, description }] });
    const started = await startTelegram({ fetch: tg.fetch }, TOKEN);
    const r = await telegramChats({ fetch: tg.fetch }, started.ok ? started.value.id : "");
    expect(r).toMatchObject({ ok: false, error: { code: "conflict", message: expect.stringContaining(says) as string } });
    expect(tg.calls.map((c) => c.method)).toEqual(["getMe", "getUpdates"]);
  });

  it("adds nothing when the test message does not arrive, and lets the choice be made again", async () => {
    const tg = bot({ sendMessage: [403, { ok: false, description: `Forbidden ${TOKEN}` }] });
    const id = await listed(tg);
    const r = await connectTelegram(ctx(tg.fetch), { id, chat: "42", name: "ops", servers: ["s1"] });
    expect(r).toMatchObject({ ok: false, error: { message: expect.stringContaining("press Start".slice(1)) as string } });
    expect(JSON.stringify(r)).not.toContain("secretsecret");
    expect(store.list()).toEqual([]);
    expect(agent.writes).toEqual([]);
    expect((await connectTelegram(ctx(bot().fetch), { id, chat: "42", name: "ops", servers: [] })).ok).toBe(true);
  });

  it("writes to no chat for a name or a choice that would be refused", async () => {
    const tg = bot();
    const id = await listed(tg);
    store.create({ type: "telegram", name: "taken", scope: "agent", fields: { chat_id: "1" }, secrets: { token: "t" } });
    for (const input of [{ chat: "43", name: "ops", servers: [] }, { chat: "42", name: "Not A Name", servers: [] }, { chat: "42", name: "taken", servers: [] }, { chat: "42", name: "ops", servers: ["nope"] }]) {
      expect((await connectTelegram(ctx(tg.fetch), { id, ...input })).ok).toBe(false);
    }
    expect(tg.calls.map((c) => c.method)).not.toContain("sendMessage");
  });

  it("forgets a token nobody used", async () => {
    const tg = bot();
    const started = await startTelegram({ fetch: tg.fetch, now: () => 1000 }, TOKEN);
    const id = started.ok ? started.value.id : "";
    expect(await telegramChats({ fetch: tg.fetch, now: () => 1000 + SETUP_TTL_MS }, id)).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("the chats of getUpdates", () => {
  const group = { id: -5, type: "group", title: "Team" };

  it("lists each chat once, the latest first, from messages, posts and being added to a group", () => {
    const chats = chatsOf([
      { message: { chat: { id: 1, type: "private", username: "ada" } } },
      { my_chat_member: { chat: group, new_chat_member: { status: "member" } } },
      { channel_post: { chat: { id: -1009, type: "channel", title: "News" } } },
      { message: { chat: { id: 1, type: "private", username: "ada" } } },
      // A reply in an ordinary group carries a thread id that names no topic.
      { message: { chat: group, message_thread_id: 12 } },
    ]);
    expect(chats.map((c) => [c.key, c.kind, c.title])).toEqual([
      ["-5", "group", "Team"],
      ["1", "private", "ada"],
      ["-1009", "channel", "News"],
    ]);
  });

  it("drops a chat the bot was removed from, its topics with it", () => {
    const chats = chatsOf([
      { message: { chat: group, is_topic_message: true, message_thread_id: 3 } },
      { my_chat_member: { chat: group, new_chat_member: { status: "kicked" } } },
    ]);
    expect(chats).toEqual([]);
  });

  it("ignores what is not an update", () => {
    expect(chatsOf(null)).toEqual([]);
    expect(chatsOf([null, 4, { message: { chat: { id: "x" } } }, { poll: {} }])).toEqual([]);
  });

  it("proposes a connection name from the bot's username", () => {
    expect(["shop_alerts_bot", "OpsBot", "bot", "_x_Bot"].map(suggestName)).toEqual(["shop_alerts", "ops", "alerts", "x"]);
  });
});
