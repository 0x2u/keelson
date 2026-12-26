import type { RecoveryDrill, RecoveryLine, Ref } from "@/contract/types";
import type { StatusView } from "@/lib/status-core";

// The recovery drill of a server: what would come back if the machine was lost, tried for real. Pure.

/** The drill in one badge. */
export function drillSummary(d: RecoveryDrill): StatusView {
  if (d.running) return { tone: "info", label: "Running", live: true };
  if (!d.ended_at) return { tone: "muted", label: "Never tried" };
  const lost = d.lines.filter((l) => l.state === "lost").length;
  if (lost > 0) return { tone: "danger", label: `${lost} would be lost` };
  return d.lines.some((l) => l.state === "doubt") ? { tone: "warning", label: "Ready, with doubts" } : { tone: "success", label: "Ready" };
}

const STATE: Record<RecoveryLine["state"], StatusView> = {
  ready: { tone: "success", label: "Comes back" },
  doubt: { tone: "warning", label: "To check" },
  lost: { tone: "danger", label: "Lost" },
};

interface DrillRow {
  state: RecoveryLine["state"];
  key: string;
  title: string;
  view: StatusView;
  detail: string;
  /** When the copy that came back was made: what was written since would be lost. */
  backupAt?: string;
  /** How long bringing it back took. */
  took?: string;
}

/** A length of time as people say it: "12 s", "3 min 20 s". */
export function lasted(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} s`;
  return s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

const nameOf = (r: Ref): string => `${r.project}/${r.service}${r.env === "production" ? "" : ` (${r.env})`}`;

/** What the drill found, what would be lost first. The images that are there are one row: they are many and say nothing. */
export function drillRows(d: RecoveryDrill): DrillRow[] {
  const fine = d.lines.filter((l) => l.kind === "image" && l.state === "ready").length;
  const rows: DrillRow[] = d.lines
    .filter((l) => !(l.kind === "image" && l.state === "ready"))
    .map((l, i) => ({
      state: l.state,
      key: `${i}`,
      title: l.service ? (l.kind === "image" ? `The image of ${nameOf(l.service)}` : nameOf(l.service)) : "The configuration and the secrets",
      view: STATE[l.state],
      detail: l.detail.charAt(0).toUpperCase() + l.detail.slice(1),
      ...(l.backup_at && l.state !== "lost" ? { backupAt: l.backup_at } : {}),
      ...(l.seconds ? { took: lasted(l.seconds) } : {}),
    }));
  if (fine > 0) rows.push({ state: "ready", key: "images", title: fine === 1 ? "The image of 1 service" : `The images of ${fine} services`, view: STATE.ready, detail: "In their registry, or built again from their repository." });
  const order = { lost: 0, doubt: 1, ready: 2 };
  return rows.sort((a, b) => order[a.state] - order[b.state]);
}

/** How long the data and the configuration took to come back, all of them one after the other; null when nothing did. */
export function drillTime(d: RecoveryDrill): string | null {
  const total = d.lines.reduce((sum, l) => sum + (l.state === "lost" ? 0 : (l.seconds ?? 0)), 0);
  return total > 0 ? lasted(total) : null;
}
