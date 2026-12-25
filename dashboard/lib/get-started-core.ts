import type { ConnectionView } from "@/contract/types";

// The "Get started" list of Home: what a new installation still needs, derived from what exists, never stored. It disappears
// on its own once the first project exists; what is left of the optional steps is then a line over the console, until it is
// done or hidden.

export type StartedId = "server" | "project" | "alerts" | "github" | "secure" | "backup";

/** Set in the browser that hid what is left. */
export const NEXT_STEPS_COOKIE = "keelson_next_steps";

export interface StartedInput {
  servers: number;
  projects: number;
  /** Somebody is told when something goes wrong: a server, or a project, has a channel. */
  told: boolean;
  /** A second factor is set up. */
  secured: boolean;
  /** A GitHub App or token is connected. */
  github: boolean;
  /** A copy of the dashboard's own state was made. */
  backedUp: boolean;
  /** The host can make the machine that runs this dashboard a server in one click (the "Use this machine" button). */
  thisMachine?: boolean;
}

export interface StartedStep {
  id: StartedId;
  title: string;
  detail: string;
  href: string;
  action: string;
  done: boolean;
  optional: boolean;
  /** The step to do now: the first one that is not done and not optional. */
  current: boolean;
  /** Why the step cannot be started yet, when it cannot. */
  waiting?: string;
}

/** The types of connection that carry an alert to somebody. */
const TELLS: Record<string, true> = { telegram: true, slack: true, slack_webhook: true, smtp: true, webhook: true };

/** Whether the alerts of a fleet reach somebody: a connection that carries them is a channel of a server or of a project, not only what a service uses. */
export const isTold = (snapshots: readonly { connections: readonly Pick<ConnectionView, "type" | "used_by">[] }[]): boolean =>
  snapshots.some((s) => s.connections.some((c) => TELLS[c.type] && c.used_by.some((r) => !r.service)));

/** The steps, in order, or null once the installation has a project (the list has done its job). */
export function getStarted(input: StartedInput): StartedStep[] | null {
  return input.projects > 0 ? null : steps(input);
}

/** What an installation that runs something would still gain from. */
export const nextSteps = (input: StartedInput): StartedStep[] => (input.projects > 0 ? steps(input).filter((s) => s.optional && !s.done) : []);

function steps(input: StartedInput): StartedStep[] {
  const hasServer = input.servers > 0;
  const list: Omit<StartedStep, "current">[] = [
    {
      id: "server",
      title: "Add a server",
      detail: input.thisMachine
        ? "Use this machine (one click) or connect another one: a Linux machine with Docker. Keelson installs its agent there."
        : "A Linux machine with Docker. Keelson installs its agent with one command.",
      href: "/servers/new",
      action: "Add server",
      done: hasServer,
      optional: false,
    },
    {
      id: "project",
      title: "Create your first project",
      detail: "From a repository, a Docker image or a file you already have.",
      href: "/projects/new",
      action: "New project",
      done: false,
      optional: false,
      ...(hasServer ? {} : { waiting: "Add a server first" }),
    },
    {
      id: "alerts",
      title: "Be told when something goes wrong",
      detail: "A message on Telegram, Slack or by mail when a deployment fails or a service goes down.",
      href: "/settings/notifications",
      action: "Choose where",
      done: input.told,
      optional: true,
      ...(hasServer ? {} : { waiting: "Add a server first" }),
    },
    {
      id: "github",
      title: "Connect GitHub",
      detail: "Pick a repository from a list and deploy on every push. One click, nothing to copy.",
      href: "/settings/integrations",
      action: "Connect GitHub",
      done: input.github,
      optional: true,
    },
    {
      id: "secure",
      title: "Protect sign-in",
      detail: "A second factor: an authenticator app or a passkey.",
      href: "/settings/security",
      action: "Set up",
      done: input.secured,
      optional: true,
    },
    {
      id: "backup",
      title: "Keep a backup copy",
      detail: "A download of this dashboard's own state, so a lost disk is not a lost setup.",
      href: "/settings/backup",
      action: "Download",
      done: input.backedUp,
      optional: true,
    },
  ];
  const current = list.find((s) => !s.done && !s.optional)?.id;
  return list.map((s) => ({ ...s, current: s.id === current }));
}
