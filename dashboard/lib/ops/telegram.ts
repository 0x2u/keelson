import { randomUUID } from "node:crypto";
import { connectionRef, nameIssues } from "@/lib/connections-core";
import { createConnection, type ConnectionOutcome, type LibraryContext } from "@/lib/ops/connections";
import { requireScope } from "@/lib/ops/context";
import { failure, invalid, ok, type OpResult } from "@/lib/ops/result";
import { callTelegram, TELEGRAM_API } from "@/lib/telegram";
import { BOT_TOKEN, chatsOf, explainTelegram, parseBot, type TelegramAnswer, type TelegramBot, type TelegramChat } from "@/lib/telegram-core";

// The simple way to add a Telegram connection, in three steps: check the pasted token, list the chats that have written to
// the bot, then send one of them a test message and add the connection. The token stays here between the steps, in memory:
// the browser gets an id to name the setup by, never the token again.

/** How long a pasted token waits for a chat to be chosen. */
export const SETUP_TTL_MS = 15 * 60_000;
const MAX_SETUPS = 20;

interface Setup {
  token: string;
  /** The chats offered so far: a choice is one of these, not whatever the browser sends. */
  chats: Map<string, TelegramChat>;
  expires: number;
}

const holder = globalThis as unknown as { keelsonTelegramSetups?: Map<string, Setup> };

function setups(now: number): Map<string, Setup> {
  const all = (holder.keelsonTelegramSetups ??= new Map());
  for (const [id, s] of all) if (s.expires <= now) all.delete(id);
  return all;
}

const EXPIRED = failure("not_found", "This setup has expired. Paste the token again.", 404);

/** A refusal of Telegram as an operation's: unreachable, a conflict with what the bot already does, or a bad request. */
function refused(answer: TelegramAnswer, step: Parameters<typeof explainTelegram>[1]): OpResult<never> {
  const message = explainTelegram(answer, step);
  if (answer.status === 0) return failure("unreachable", message, 502);
  return answer.status === 409 ? failure("conflict", message, 409) : failure("invalid", message, 400);
}

export interface TelegramDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

export interface TelegramSetup {
  id: string;
  bot: TelegramBot;
}

export async function startTelegram(deps: TelegramDeps, token: string): Promise<OpResult<TelegramSetup>> {
  if (!BOT_TOKEN.test(token)) return invalid("token", "That is not a bot token: @BotFather gives one that looks like 123456789:AAF….");
  const answer = await callTelegram(deps.fetch ?? fetch, TELEGRAM_API, token, "getMe");
  if (!answer.ok) return refused(answer, "bot");
  const bot = parseBot(answer.result);
  if (!bot) return failure("internal", "Telegram's answer was not what was expected.", 502);
  const now = (deps.now ?? Date.now)();
  const all = setups(now);
  // The oldest goes first: a map keeps the order of insertion.
  if (all.size >= MAX_SETUPS) all.delete(all.keys().next().value as string);
  const id = randomUUID();
  all.set(id, { token, chats: new Map(), expires: now + SETUP_TTL_MS });
  return ok({ id, bot });
}

/**
 * The chats that have written to the bot. getUpdates is asked without an offset, so nothing is marked as read and the bot's
 * own program, when there will be one, still receives every message.
 */
export async function telegramChats(deps: TelegramDeps, id: string): Promise<OpResult<{ chats: TelegramChat[] }>> {
  const setup = setups((deps.now ?? Date.now)()).get(id);
  if (!setup) return EXPIRED;
  const answer = await callTelegram(deps.fetch ?? fetch, TELEGRAM_API, setup.token, "getUpdates", { timeout: 0 });
  if (!answer.ok) return refused(answer, "chats");
  const chats = chatsOf(answer.result);
  for (const c of chats) setup.chats.set(c.key, c);
  return ok({ chats });
}

export interface TelegramConnectInput {
  id: string;
  /** The key of one of the chats listed. */
  chat: string;
  name: string;
  servers: string[];
}

/** Sends the chosen chat a test message and, when it arrived, adds the connection and puts it on the chosen servers. */
export async function connectTelegram(ctx: LibraryContext, input: TelegramConnectInput, now: number = Date.now()): Promise<OpResult<ConnectionOutcome>> {
  const scope = requireScope(ctx, "config");
  if (scope) return scope;
  const setup = setups(now).get(input.id);
  if (!setup) return EXPIRED;
  const chat = setup.chats.get(input.chat);
  if (!chat) return invalid("chat", "Choose one of the chats found.");
  // Everything that would refuse the connection is checked before anything is written to the chat.
  const [badName] = nameIssues(input.name);
  if (badName) return invalid("name", badName.message);
  if (ctx.store.get("telegram", input.name)) return failure("conflict", `There is already a connection ${connectionRef("telegram", input.name)}.`, 409);
  const type = ctx.types.find((t) => t.name === "telegram");
  if (!type) return failure("unreachable", "No server answers, so the connection cannot be added now.", 502);
  if (chat.threadId !== undefined && !type.fields.some((f) => f.name === "thread_id")) return invalid("chat", "The agents are too old to write into a topic. Choose the group itself, or update them.");
  if (input.servers.some((s) => !ctx.servers.some((x) => x.id === s))) return invalid("server", "That server is not registered.");

  const thread = chat.threadId === undefined ? {} : { message_thread_id: Number(chat.threadId) };
  const sent = await callTelegram(ctx.fetch ?? fetch, TELEGRAM_API, setup.token, "sendMessage", { chat_id: chat.chatId, text: "✅ Test from the Keelson dashboard: alerts will arrive in this chat.", ...thread });
  if (!sent.ok) return refused(sent, "message");

  const created = await createConnection(ctx, {
    type: "telegram",
    name: input.name,
    fields: { chat_id: chat.chatId, ...(chat.threadId === undefined ? {} : { thread_id: chat.threadId }) },
    secrets: { token: setup.token },
    servers: input.servers,
  });
  if (created.ok) setups(now).delete(input.id);
  return created;
}
