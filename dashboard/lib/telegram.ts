import type { TelegramAnswer } from "@/lib/telegram-core";

/** Fixed, like GitHub's: a token pasted into the simple setup only ever goes to this address. */
export const TELEGRAM_API = "https://api.telegram.org";
const TIMEOUT_MS = 8000;

/**
 * One call of the Bot API. The token is part of the address, so nothing of a failure is passed on but its kind: fetch's own
 * errors quote the address. Redirects are never followed, nothing is cached.
 */
export async function callTelegram(doFetch: typeof fetch, base: string, token: string, method: "getMe" | "getUpdates" | "sendMessage", body: Record<string, unknown> = {}): Promise<TelegramAnswer> {
  let res: Response;
  try {
    res = await doFetch(`${base.replace(/\/+$/, "")}/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "keelson-dashboard" },
      body: JSON.stringify(body),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, status: 0, ...(timedOut ? { timedOut } : {}) };
  }
  const answer = (await res.json().catch(() => null)) as { ok?: unknown; result?: unknown; description?: unknown } | null;
  return {
    ok: res.ok && answer?.ok === true,
    status: res.status,
    result: answer?.result,
    ...(typeof answer?.description === "string" ? { description: answer.description } : {}),
  };
}
