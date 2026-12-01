import { serverStatus, type Reach, type Tone } from "@/lib/status-core";

/** One server as /api/fleet/health reports it: the attention model's verdict for it. */
export interface ServerDotStatus {
  id: string;
  reach: Reach;
  /** A machine that only builds: its absence is not an incident. */
  machine: boolean;
  tone: Tone;
  label: string;
  count: number;
}

export interface ServerDot {
  tone: Tone;
  /** For the tooltip and screen readers: the colour is never the only carrier. */
  label: string;
}

/** The sidebar's dot for a server: grey while unknown, then the same status every other place shows (Online, the attention verdict, Unreachable). */
export function serverDot(status: ServerDotStatus | undefined): ServerDot {
  if (!status) return { tone: "muted", label: "Status unknown" };
  const { tone, label } = serverStatus({ reach: status.reach, machine: status.machine, attention: status });
  return { tone, label };
}
