// Which servers stopped answering, and when to say so. Pure: lib/server-watch.ts asks the agents, keeps the outages and has the
// alerts sent.

/** How long a server must be silent before anyone is told: an agent that restarts or updates is back well before. */
export const TELL_AFTER_MS = 3 * 60_000;

export interface Outage {
  /** When it was first found silent (milliseconds). */
  since: number;
  /** The server whose channels were told; null while nobody was. */
  toldBy: string | null;
}

export interface Look {
  id: string;
  name: string;
  /** It answered this dashboard at least once: one that never did is not down, it is not set up. */
  known: boolean;
  answers: boolean;
}

export interface Judgement {
  /** Outages that begin. */
  begin: string[];
  /** Servers to tell about now. */
  tell: { id: string; name: string; since: number }[];
  /** Outages that are over; `told` when someone heard of it, and so should hear of its end. */
  end: { id: string; name: string; since: number; told: boolean }[];
}

/**
 * What a look at every server says. When none answers, it is this dashboard that is cut off and nothing is concluded, neither
 * that a server is down nor when one was: an outage begins when the others can be reached and it cannot.
 */
export function judge(looks: readonly Look[], outages: ReadonlyMap<string, Outage>, now: number): Judgement {
  const out: Judgement = { begin: [], tell: [], end: [] };
  if (!looks.some((l) => l.answers)) return out;
  for (const { id, name, known, answers } of looks) {
    const outage = outages.get(id);
    if (answers) {
      if (outage) out.end.push({ id, name, since: outage.since, told: outage.toldBy !== null });
    } else if (!outage) {
      if (known) out.begin.push(id);
    } else if (outage.toldBy === null && now - outage.since >= TELL_AFTER_MS) {
      out.tell.push({ id, name, since: outage.since });
    }
  }
  return out;
}
