import { DEFAULT_BACKUP_SCHEDULE, SCRIPT_TIMEOUT } from "@/lib/service-edit-core";
import { WORKER_RUN, type ServiceDraft, type StackId } from "@/lib/stack-detect-core";

// How a program of the repository runs, as the new-project wizard asks it: the detection guesses, and the operator says. The
// answer changes the kind of the service (a container, or a job) and nothing else of what was found. Pure.

/** Answers visitors, stays up with no port, runs at set times, or runs when someone starts it. */
export type RunMode = "web" | "always" | "schedule" | "manual";

export interface RunChoice {
  mode: RunMode;
  /** schedule: when it runs. */
  schedule: string;
  /** schedule: the time zone it is read in; the server's without one. */
  timezone?: string;
  /** The command that starts it, of a build that writes its own Dockerfile. */
  start?: string;
}

/** The stacks that say nothing for sure of how the program runs: a framework of websites does. */
const OPEN: readonly StackId[] = ["node-api", "python", "go", "dockerfile", "compose-build"];

/** Whether the wizard asks how the service runs: a program built from the repository, that keeps nothing in a volume. */
export const asksRunMode = (s: ServiceDraft): boolean => (s.kind === "container" || s.kind === "job") && s.build !== undefined && OPEN.includes(s.stack) && (s.run?.volumes ?? []).length === 0;

/** What the detection guessed. */
export function runChoiceOf(s: ServiceDraft): RunChoice {
  const mode = s.kind === "job" ? (s.schedule === undefined ? "manual" : "schedule") : s.routed ? "web" : "always";
  return { mode, schedule: s.schedule ?? DEFAULT_BACKUP_SCHEDULE, ...(s.build?.start === undefined ? {} : { start: s.build.start }) };
}

/** Whether the command that starts the service can be typed: a Dockerfile has its own, and a Go program is its own. */
export const asksStart = (s: ServiceDraft): boolean => s.build?.preset === "python" || s.build?.preset === "node";

const DEFAULT_PORTS: Partial<Record<StackId, number>> = { "node-api": 3000, python: 8000 };

/** The service as the operator says it runs; without an answer, as it was found. */
export function withRunChoice(s: ServiceDraft, choice: RunChoice | undefined): ServiceDraft {
  if (choice === undefined || !asksRunMode(s)) return s;
  const found = runChoiceOf(s);
  const start = choice.start?.trim();
  const started: ServiceDraft = asksStart(s) ? { ...s, build: { ...s.build, start: start || undefined } } : s;
  if (choice.mode === found.mode && choice.mode !== "schedule") return started;
  // A migration belongs to what serves; a job runs its command and nothing before.
  const { run, timeout, beforeActivate, ...rest } = started;
  switch (choice.mode) {
    case "web": {
      const port = run?.port ?? DEFAULT_PORTS[s.stack] ?? 8080;
      return { ...rest, kind: "container", run: { port, health: { tcp: { port } } }, routed: true };
    }
    case "always":
      return { ...rest, kind: "container", run: WORKER_RUN, routed: false, ...(beforeActivate ? { beforeActivate } : {}) };
    case "schedule":
    case "manual":
      return { ...rest, kind: "job", ...(choice.mode === "schedule" ? { schedule: choice.schedule.trim(), ...(choice.timezone ? { timezone: choice.timezone } : {}) } : {}), timeout: timeout ?? SCRIPT_TIMEOUT, routed: false };
  }
}
