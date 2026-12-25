import type { HostCheck, HostCheckCategory, HostHealth } from "@/contract/types";
import type { StatusView, Tone } from "@/lib/status-core";

/** How a check shows: its colour and the word that says how soon to act. */
export function checkView(status: HostCheck["status"]): StatusView {
  switch (status) {
    case "ok":
      return { tone: "success", label: "Fine" };
    case "info":
      return { tone: "info", label: "Note" };
    case "warn":
      return { tone: "warning", label: "Soon" };
    case "critical":
      return { tone: "danger", label: "Now" };
    case "unknown":
      return { tone: "muted", label: "Cannot tell" };
  }
}

const RANK: Record<HostCheck["status"], number> = { critical: 0, warn: 1, unknown: 2, info: 3, ok: 4 };

/** What needs a look first: the worst, then the ones the agent could not check, then notes, then what is fine; the agent's order inside each. */
export function sortedChecks(checks: readonly HostCheck[]): HostCheck[] {
  return checks.map((c, i) => ({ c, i })).sort((a, b) => RANK[a.c.status] - RANK[b.c.status] || a.i - b.i).map(({ c }) => c);
}

export const CATEGORIES: { id: HostCheckCategory; title: string; description: string }[] = [
  { id: "exposure", title: "Exposure", description: "What the internet can reach on this machine." },
  { id: "containers", title: "Containers", description: "Containers that could take the machine over." },
  { id: "system", title: "System", description: "Updates, restarts, SSH and the firewall." },
  { id: "resources", title: "Resources", description: "Space and memory." },
];

/** The checks by category, in the order of CATEGORIES, each sorted; a category without a check is left out. */
export function groupedChecks(health: HostHealth): { id: HostCheckCategory; title: string; description: string; checks: HostCheck[] }[] {
  return CATEGORIES.map((c) => ({ ...c, checks: sortedChecks(health.checks.filter((k) => k.category === c.id)) })).filter((g) => g.checks.length > 0);
}

/** One line for the head of the section: what is not fine, counted. Notes and what cannot be told are not problems. */
export function healthSummary(health: HostHealth): string {
  const n = (s: HostCheck["status"]) => health.checks.filter((c) => c.status === s).length;
  const parts = [n("critical") > 0 && `${n("critical")} to do now`, n("warn") > 0 && `${n("warn")} to do soon`, n("unknown") > 0 && `${n("unknown")} the agent cannot check`].filter(Boolean);
  return parts.length === 0 ? "Everything the agent can see is fine." : `${parts.join(", ")}.`;
}

const TONE: Record<HostCheck["status"], Tone> = { critical: "danger", warn: "warning", unknown: "muted", info: "success", ok: "success" };

/**
 * The machine's security in two lines for a server card: what the internet can reach (exposure and containers) and the
 * system. Each says its worst finding by title, or that it is fine; a note is fine, what cannot be told says so.
 */
export function securityLines(health: HostHealth): { key: "exposure" | "system"; label: string; tone: Tone; text: string; count: number }[] {
  const line = (key: "exposure" | "system", label: string, cats: HostCheckCategory[], fine: string, fineTone: Tone = "success") => {
    const checks = sortedChecks(health.checks.filter((c) => cats.includes(c.category)));
    const problems = checks.filter((c) => c.status === "critical" || c.status === "warn");
    const worst = checks[0];
    if (worst === undefined) return { key, label, tone: "muted" as Tone, text: "Not checked", count: 0 };
    if (problems.length > 0) return { key, label, tone: TONE[worst.status], text: worst.title, count: problems.length };
    if (checks.every((c) => c.status === "unknown")) return { key, label, tone: "muted" as Tone, text: "Cannot tell", count: 0 };
    return { key, label, tone: fineTone, text: fine, count: 0 };
  };
  // "Up to date" is said only by the check that looked at the packages.
  const updates = health.checks.find((c) => c.id === "updates")?.status;
  const system = updates === "info" ? { fine: "Updates waiting", tone: "info" as Tone } : updates === "unknown" ? { fine: "Updates unknown", tone: "muted" as Tone } : { fine: "Up to date" };
  return [line("exposure", "Exposure", ["exposure", "containers"], "Nothing exposed"), line("system", "System", ["system"], system.fine, system.tone)];
}
