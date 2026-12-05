// The "Get started" list of Home: what a new installation still needs, derived from what exists, never stored. It disappears
// on its own once the first project exists; the optional steps after that live in Settings.

export type StartedId = "server" | "project" | "github" | "secure" | "backup";

export interface StartedInput {
  servers: number;
  projects: number;
  /** A second factor is set up. */
  secured: boolean;
  /** A GitHub App or token is connected. */
  github: boolean;
  /** A copy of the dashboard's own state was downloaded. */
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

/** The steps, in order, or null once the installation has a project (the list has done its job). */
export function getStarted(input: StartedInput): StartedStep[] | null {
  if (input.projects > 0) return null;
  const hasServer = input.servers > 0;
  const steps: Omit<StartedStep, "current">[] = [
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
  const current = steps.find((s) => !s.done && !s.optional)?.id;
  return steps.map((s) => ({ ...s, current: s.id === current }));
}
