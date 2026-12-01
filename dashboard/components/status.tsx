// Status is shown as a dot and a word; the Badge component is for counts and labels, not for state.
import type { ServiceState } from "@/contract/types";
import { cn } from "@/lib/utils";
import {
  BACKUP_STATES,
  containerStatus,
  deploymentStatus,
  jobRunStatus,
  serverStatus,
  serviceStatus,
  type Reach,
  type ServerAttention,
  type StatusView,
  type Tone,
} from "@/lib/status-core";

const DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  info: "bg-info",
  muted: "bg-muted-foreground/50",
};

/** A coloured dot. Never the only carrier of meaning: pair it with a label or a title. */
export function StatusDot({ tone, live, className }: { tone: Tone; live?: boolean; className?: string }) {
  return (
    <span aria-hidden className={cn("relative inline-flex size-2 shrink-0", className)}>
      {live && <span className={cn("absolute inline-flex size-full animate-ping rounded-full opacity-60", DOT[tone])} />}
      <span className={cn("relative inline-flex size-2 rounded-full", DOT[tone])} />
    </span>
  );
}

const LABEL: Record<Tone, string> = {
  success: "text-foreground",
  warning: "text-warning-text",
  danger: "text-destructive-text",
  info: "text-foreground",
  muted: "text-muted-foreground",
};

/**
 * A status from lib/status: a dot and a word, no pill. A healthy state is plain text; only a state that asks for a look
 * (warning, danger) colours its word. Callers pass a looked-up view, never a {tone, label} written in place (a test enforces it).
 */
export function StatusBadge({ view }: { view: StatusView }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm whitespace-nowrap", LABEL[view.tone])}>
      <StatusDot tone={view.tone} live={view.live} />
      {view.label}
    </span>
  );
}

/** `version` is what the deployment put in service: a roll back that worked then says which version it went back to. `waitingFor` tells a pending deployment's approval from its queue. */
export function DeploymentBadge({ status, trigger, version, waitingFor }: { status: string; trigger?: string; version?: string; waitingFor?: string }) {
  return <StatusBadge view={deploymentStatus(status, { trigger, version, waitingFor })} />;
}

export function JobBadge({ status }: { status: string }) {
  return <StatusBadge view={jobRunStatus(status)} />;
}

/** The state the agent computes for a service of an environment. */
export function ServiceStateBadge({ state }: { state: ServiceState }) {
  return <StatusBadge view={serviceStatus(state)} />;
}

export function BackupBadge({ state }: { state: keyof typeof BACKUP_STATES }) {
  return <StatusBadge view={BACKUP_STATES[state]} />;
}

export function ContainerBadge({ state, health }: { state: string; health?: string }) {
  return <StatusBadge view={containerStatus(state, health)} />;
}

/** The one badge a server wears everywhere: Online, the attention verdict, Offline or Unreachable. */
export function ServerStatusBadge({ reach, machine, attention }: { reach: Reach; machine?: boolean; attention?: ServerAttention }) {
  return <StatusBadge view={serverStatus({ reach, machine, attention })} />;
}
