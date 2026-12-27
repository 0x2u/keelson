import type { DatabaseServerUpdate, PostgresStatus, PostgresUpgrade } from "@/contract/types";

// What the cards of the managed PostgreSQL and MySQL say about their version. Pure: no request, no React.

/** The database servers Keelson runs. */
export type ManagedEngine = "postgres" | "mysql";

export const managedText = (databases: number): string => `Holds ${databases === 1 ? "the managed database" : `the ${databases} managed databases`} of this server.`;

type Updated = { update?: DatabaseServerUpdate };

/** The update that runs now, if one does. */
export const runningUpdate = (s: Updated): DatabaseServerUpdate | undefined => (s.update && !s.update.ended_at ? s.update : undefined);

/** The last update, once it worked. */
export const endedUpdate = (s: Updated): DatabaseServerUpdate | undefined => (s.update?.ended_at && s.update.phase === "done" ? s.update : undefined);

/** What the running update does now, and whether the databases answer meanwhile. */
export function updateStep(u: DatabaseServerUpdate, name: string): { title: string; text: string; away: boolean } {
  switch (u.phase) {
    case "saving":
      return { title: `Updating ${name}: backing up`, text: "The databases answer as usual.", away: false };
    case "waiting":
      return { title: `Updating ${name}: waiting`, text: "The backups and deployments that run end first. The databases answer.", away: false };
    case "restarting":
      return { title: `${name} restarts`, text: "The databases answer again in some seconds.", away: true };
    default:
      return { title: `Updating ${name}: downloading`, text: "The databases answer as usual.", away: false };
  }
}

/** Why the last update did not work. */
export function updateFailure(s: Updated, name: string): { title: string; text: string } | undefined {
  if (s.update?.phase !== "failed") return undefined;
  return { title: `${name} was not updated`, text: `It runs${s.update.from ? ` on ${s.update.from}` : ""} with its data, as before. ${sentence(s.update.error ?? "")}` };
}

/** What the last update did: "16.15 to 16.16". */
export function updateFact(u: DatabaseServerUpdate): string {
  if (!u.away_seconds) return "Nothing newer";
  return u.from && u.to && u.from !== u.to ? `${u.from} to ${u.to}` : "New build";
}

/** The upgrade that runs now, if one does. */
export function runningUpgrade(p: Pick<PostgresStatus, "upgrade">): PostgresUpgrade | undefined {
  return p.upgrade && !p.upgrade.ended_at ? p.upgrade : undefined;
}

/** "23 seconds", "4 minutes". */
export function durationText(seconds: number): string {
  if (seconds < 100) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.round(seconds / 60);
  return minutes < 100 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`;
}

/** How long the databases are away for data whose trial took that long: the move also stops, compares and starts. */
function awayText(trial: number): string {
  return `The trial took ${durationText(trial)}: count two to three times that.`;
}

/** What the running upgrade does now, and whether the databases answer meanwhile. */
export function upgradeStep(u: PostgresUpgrade): { title: string; text: string; away: boolean } {
  switch (u.phase) {
    case "waiting":
      return { title: `The trial of PostgreSQL ${u.to} worked`, text: "Waiting for the backups and deployments that run. The databases answer.", away: false };
    case "copying":
      return { title: `Moving to PostgreSQL ${u.to}`, text: `The databases do not answer while they are copied and compared${u.trial_seconds ? `. ${awayText(u.trial_seconds)}` : "."}`, away: true };
    case "starting":
      return { title: `Starting PostgreSQL ${u.to}`, text: "The copy is complete and has every row. The databases answer in a moment.", away: true };
    default:
      return { title: `Trying PostgreSQL ${u.to} on a copy`, text: "The databases answer as usual.", away: false };
  }
}

/** How the last upgrade ended, while it is worth saying. One that worked is said by the version itself and by the data it left. */
export function upgradeResult(p: Pick<PostgresStatus, "upgrade" | "major">): { tone: "success" | "warning"; title: string; text: string } | undefined {
  const u = p.upgrade;
  if (!u?.ended_at) return undefined;
  if (u.phase === "failed") {
    // A later upgrade by another way made it history.
    return p.major === u.from ? { tone: "warning", title: `PostgreSQL was not upgraded to ${u.to}`, text: `It runs on version ${u.from} with its data, as before. ${sentence(u.error ?? "")}` } : undefined;
  }
  if (u.try_only) {
    return p.major === u.from
      ? { tone: "success", title: `PostgreSQL ${u.to} takes these databases`, text: `The trial on a copy worked and nothing was changed. How long the databases will be away: ${lower(awayText(u.trial_seconds ?? 0))}` }
      : undefined;
  }
  return undefined;
}

const lower = (s: string): string => `${s[0].toLowerCase()}${s.slice(1)}`;
const sentence = (s: string): string => (s === "" ? "" : `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`);

/** The line about the data kept from before the last change of version. */
export function previousText(p: Pick<PostgresStatus, "previous" | "major" | "upgrade">): string {
  if (!p.previous) return "";
  const away = p.upgrade?.phase === "done" && p.upgrade.to === p.major && p.upgrade.away_seconds ? ` The databases were away for ${durationText(p.upgrade.away_seconds)}.` : "";
  return `Everything works? Delete them. Until then you can go back, without what was written since.${away}`;
}
