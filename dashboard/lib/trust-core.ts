import type { Proof, Ref } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { servicesOf } from "@/lib/fleet-cache-core";
import { canRunServices } from "@/lib/machine-core";
import { serviceHref } from "@/lib/nav-core";
import type { Tone } from "@/lib/status-core";

// The one line of Home about what has been proven rather than merely configured: a backup nobody restored is a hope, an
// alert nobody received is a hope. The agent records the latest success of each proof (GET /v2/proofs: a key that opened a
// backup, a restore test, a delivered alert); this counts them against what exists. Pure: the page reads the proofs.

/** What one server says: its snapshot and its proofs; `proofs` is null when they could not be read, which leaves the server out. */
export interface ServerTrust {
  snapshot: Pick<ServerSnapshot, "server" | "reach" | "projects">;
  proofs: readonly Proof[] | null;
}

export interface Trust {
  tone: Tone;
  text: string;
  /** Where to start: the first database whose restore was never tested; null when there is nothing to do. */
  href: string | null;
  /** The next thing to prove, in words; null when everything is proven. */
  next: string | null;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Databases with a backup section, against the restore tests and key proofs on record, and the servers against the alert
 * proofs. Null when there is nothing to prove (no database that backs up, no server that was read): a line about nothing
 * would be noise.
 */
export function trust(servers: readonly ServerTrust[]): Trust | null {
  const read = servers.filter((s) => s.snapshot.reach === "up" && s.proofs !== null && canRunServices(s.snapshot.server));
  let databases = 0;
  let restored = 0;
  let keyed = 0;
  let firstUnrestored: { ref: Ref; server: string } | null = null;
  let alerted = 0;
  for (const { snapshot, proofs } of read) {
    const list = proofs ?? [];
    if (list.some((p) => p.kind === "alert")) alerted++;
    for (const svc of servicesOf(snapshot)) {
      if (!svc.database?.backups) continue;
      databases++;
      const has = (kind: string) => list.some((p) => p.kind === kind && p.project === svc.project && p.service === svc.service && p.env === svc.env);
      if (has("key")) keyed++;
      if (has("restore")) restored++;
      else firstUnrestored ??= { ref: svc, server: snapshot.server.name };
    }
  }
  if (databases === 0 && read.length === 0) return null;

  const parts: string[] = [];
  if (databases > 0) parts.push(`restore tested on ${restored} of ${plural(databases, "database")}`, `backup key proven on ${keyed} of ${databases}`);
  parts.push(`alerts tested on ${alerted} of ${plural(read.length, "server")}`);
  const text = parts[0].charAt(0).toUpperCase() + parts[0].slice(1) + (parts.length > 1 ? `, ${parts.slice(1).join(", ")}` : "");

  const complete = restored === databases && keyed === databases && alerted === read.length;
  const next = firstUnrestored
    ? `restore test of ${firstUnrestored.ref.project}/${firstUnrestored.ref.service}`
    : keyed < databases
      ? "a backup key proof"
      : alerted < read.length
        ? "a test alert"
        : null;
  return { tone: complete ? "success" : "info", text, href: firstUnrestored ? serviceHref(firstUnrestored.ref) : null, next };
}
