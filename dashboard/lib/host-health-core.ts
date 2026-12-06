import type { HostCheck, HostHealth } from "@/contract/types";
import type { StatusView } from "@/lib/status-core";

/** How a check shows: its colour and the word that says how soon to act. */
export function checkView(status: HostCheck["status"]): StatusView {
  switch (status) {
    case "ok":
      return { tone: "success", label: "Fine" };
    case "warn":
      return { tone: "warning", label: "Soon" };
    case "critical":
      return { tone: "danger", label: "Now" };
    case "unknown":
      return { tone: "muted", label: "Cannot tell" };
  }
}

const RANK: Record<HostCheck["status"], number> = { critical: 0, warn: 1, unknown: 2, ok: 3 };

/** What needs a look first: the worst, then the ones the agent could not check, then what is fine; the agent's order inside each. */
export function sortedChecks(health: HostHealth): HostCheck[] {
  return health.checks.map((c, i) => ({ c, i })).sort((a, b) => RANK[a.c.status] - RANK[b.c.status] || a.i - b.i).map(({ c }) => c);
}

/** One line for the head of the section: what is not fine, counted. */
export function healthSummary(health: HostHealth): string {
  const n = (s: HostCheck["status"]) => health.checks.filter((c) => c.status === s).length;
  const parts = [n("critical") > 0 && `${n("critical")} to do now`, n("warn") > 0 && `${n("warn")} to do soon`, n("unknown") > 0 && `${n("unknown")} the agent cannot check`].filter(Boolean);
  return parts.length === 0 ? "Everything the agent can see is fine." : `${parts.join(", ")}.`;
}
