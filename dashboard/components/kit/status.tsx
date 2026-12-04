import type { ServiceState } from "@/contract/types";
import { StatusBadge, StatusText } from "@/components/ui/badge";
import { BACKUP_STATES, containerStatus, deploymentStatus, jobRunStatus, serverStatus, serviceStatus, type Reach, type ServerAttention } from "@/lib/status-core";

// The domain's states as badges, each looked up in lib/status-core (the one vocabulary). Never write a {tone, label} in
// place. `plain` draws dot + word without the pill (dense rows).

export function DeploymentBadge({ status, trigger, version, waitingFor, plain }: { status: string; trigger?: string; version?: string; waitingFor?: string; plain?: boolean }) {
  const view = deploymentStatus(status, { trigger, version, waitingFor });
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}

export function ServiceStateBadge({ state, plain }: { state: ServiceState; plain?: boolean }) {
  const view = serviceStatus(state);
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}

export function JobBadge({ status, plain }: { status: string; plain?: boolean }) {
  const view = jobRunStatus(status);
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}

export function BackupBadge({ state, plain }: { state: keyof typeof BACKUP_STATES; plain?: boolean }) {
  const view = BACKUP_STATES[state];
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}

export function ContainerBadge({ state, health, plain }: { state: string; health?: string; plain?: boolean }) {
  const view = containerStatus(state, health);
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}

/** The one badge a server wears everywhere: online, the attention verdict, offline or unreachable. */
export function ServerStatusBadge({ reach, machine, attention, plain }: { reach: Reach; machine?: boolean; attention?: ServerAttention; plain?: boolean }) {
  const view = serverStatus({ reach, machine, attention });
  return plain ? <StatusText view={view} /> : <StatusBadge view={view} />;
}
