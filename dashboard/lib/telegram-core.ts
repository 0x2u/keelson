// What Telegram's Bot API answers, read into what the dashboard shows: the bot a token belongs to, the chats that have
// written to it, and why something was refused. Pure; lib/telegram.ts makes the calls, lib/ops/telegram.ts keeps the steps.

/** A token as @BotFather gives it: the bot's id, a colon, the key. Checked before it is ever put into an address. */
export const BOT_TOKEN = /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/;

export interface TelegramBot {
  /** Without the @: it makes the https://t.me/<username> link. */
  username: string;
  name: string;
}

export interface TelegramChat {
  /** The chat, or "<chat>:<topic>": what a choice is named by. */
  key: string;
  chatId: string;
  /** A topic of a forum group. */
  threadId?: string;
  topic?: string;
  kind: "private" | "group" | "channel";
  title: string;
}

/** One call to the API: what it answered, or status 0 when nothing did. */
export interface TelegramAnswer {
  ok: boolean;
  status: number;
  result?: unknown;
  /** Telegram's own words. Read to tell refusals apart, never shown: they may quote the request. */
  description?: string;
  timedOut?: boolean;
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : undefined);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The answer of getMe; null when it is not a bot's. */
export function parseBot(result: unknown): TelegramBot | null {
  const me = object(result);
  const username = text(me?.username);
  return /^[A-Za-z0-9_]{3,64}$/.test(username) ? { username, name: text(me?.first_name) || username } : null;
}

/** The parts of an update that say which chat it came from: a message, a post, or the bot being added or removed. */
const CARRIERS = ["message", "edited_message", "channel_post", "edited_channel_post", "my_chat_member"] as const;

/** The chats in the answer of getUpdates, the one heard from last first. A chat the bot was removed from is left out. */
export function chatsOf(updates: unknown): TelegramChat[] {
  const seen = new Map<string, TelegramChat>();
  // Deleted first so that the map's order is the order chats were last heard from.
  const heard = (chat: TelegramChat) => {
    seen.delete(chat.key);
    seen.set(chat.key, chat);
  };
  for (const update of Array.isArray(updates) ? updates : []) {
    for (const carrier of CARRIERS) {
      const message = object(object(update)?.[carrier]);
      const chat = object(message?.chat);
      if (!message || !chat || !Number.isSafeInteger(chat.id)) continue;
      const chatId = String(chat.id);
      const status = object(message.new_chat_member)?.status;
      if (status === "left" || status === "kicked") {
        for (const key of [...seen.keys()]) if (key === chatId || key.startsWith(`${chatId}:`)) seen.delete(key);
        continue;
      }
      const kind = chat.type === "private" ? "private" : chat.type === "channel" ? "channel" : "group";
      const title = text(chat.title) || [text(chat.first_name), text(chat.last_name)].filter(Boolean).join(" ") || text(chat.username) || chatId;
      heard({ key: chatId, chatId, kind, title });
      const thread = message.message_thread_id;
      // message_thread_id is also set on replies in ordinary groups: only a topic message names a topic.
      if (message.is_topic_message === true && Number.isSafeInteger(thread)) {
        const key = `${chatId}:${String(thread)}`;
        const named = text(object(object(message.reply_to_message)?.forum_topic_created)?.name);
        heard({ key, chatId, threadId: String(thread), kind, title, topic: named || seen.get(key)?.topic || `topic ${String(thread)}` });
      }
    }
  }
  return [...seen.values()].reverse();
}

/** A connection name from the bot's username: "shop_alerts_bot" is "shop_alerts". */
export function suggestName(username: string): string {
  const name = username
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/[_-]?bot$/, "")
    .replace(/^[_-]+/, "")
    .slice(0, 63);
  return name || "alerts";
}

/** Why a call was refused, in a sentence that says what to do. It never repeats Telegram's words or the token. */
export function explainTelegram(answer: TelegramAnswer, step: "bot" | "chats" | "message"): string {
  if (answer.status === 0) return answer.timedOut ? "api.telegram.org did not answer in time. Try again." : "Could not reach api.telegram.org. Check the dashboard's internet access.";
  if (answer.status === 401 || answer.status === 404) return "Telegram does not know this token. Copy it again from @BotFather.";
  if (answer.status === 429) return "Telegram asks to slow down. Wait a moment and try again.";
  if (step === "chats" && answer.status === 409) {
    return /webhook/i.test(answer.description ?? "")
      ? "This bot sends its updates to a webhook, so Keelson cannot see who wrote to it. Nothing was changed. Use a new bot, delete the webhook yourself (deleteWebhook) if nothing needs it, or enter the chat id by hand."
      : "Another program is reading this bot's messages, so Keelson cannot. Stop it, use a new bot, or enter the chat id by hand.";
  }
  if (step === "message" && answer.status === 403) return "The bot may not write there. Press Start in the chat, or add the bot to the group again.";
  if (step === "message" && answer.status === 400) return "Telegram refused the message: the chat or its topic may be gone, or the bot may not write in it.";
  return `Telegram answered ${answer.status}. Try again.`;
}
