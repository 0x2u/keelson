import type { ConnectionOutcome, ServerOutcome } from "@/lib/ops/connections";

// What the operator is told after an operation on a connection. The library is written first and the servers after, so an
// operation can succeed in the library and fail on a server: that is a warning that names the server and says what is left to
// do, not an error (nothing was lost, the server is only out of date).

export interface OutcomeMessage {
  tone: "success" | "warning";
  title: string;
  description?: string;
}

const names = (list: readonly ServerOutcome[]): string => list.map((o) => o.serverName).join(", ");

/** `verb` is the sentence of what was done: "Saved telegram/ops". */
export function outcomeMessage(verb: string, outcome: Pick<ConnectionOutcome, "servers">): OutcomeMessage {
  const good = outcome.servers.filter((o) => o.ok);
  const bad = outcome.servers.filter((o) => !o.ok);
  const done = good.length > 0 ? `${good[0].action === "push" ? "Pushed to" : "Removed from"} ${names(good)}.` : undefined;
  if (bad.length === 0) return { tone: "success", title: verb, ...(done ? { description: done } : {}) };
  const failed = bad.map((o) => `${o.serverName}: ${(o.message ?? "failed").replace(/\.+$/, "")}.`).join(" ");
  const retry = bad[0].action === "push" ? " It shows as out of date until you push it again." : " Try again.";
  return { tone: "warning", title: `${verb}, but not on every server`, description: `${done ? `${done} ` : ""}${failed}${retry}` };
}
