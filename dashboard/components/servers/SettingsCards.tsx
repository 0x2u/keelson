"use client";

import { ArrowUpCircleIcon, CheckIcon, PowerOffIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useActionState, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { deleteServerAction } from "@/app/actions";
import { savePublicIpAction, type PublicIpState } from "@/app/public-ip-actions";
import { saveServicesDomainAction, type ServicesDomainState } from "@/app/services-domain-actions";
import { ConfirmDialog, StepUpAction } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { FactRows } from "@/components/ui/data";
import { TextField } from "@/components/ui/form";
import type { AgentUpdate } from "@/lib/agent-binaries-core";
import type { StatusView } from "@/lib/status-core";
import { toastCopy } from "@/lib/toast-core";

const AGENT_STATE: Record<AgentUpdate, StatusView> = {
  current: { tone: "success", label: "Up to date" },
  older: { tone: "info", label: "Update available" },
  newer: { tone: "warning", label: "Newer than this dashboard" },
  different: { tone: "info", label: "Another version available" },
  unknown: { tone: "muted", label: "Version unknown" },
};

/**
 * The agent running on a server against the one this dashboard carries, with the way to replace it. `relay`: the server
 * connects out, so it is updated and removed by a command run on it, not over SSH.
 */
export function AgentCard({ serverId, running, carried, state, relay = false }: { serverId: string; running: string | null; carried: string | null; state: AgentUpdate; relay?: boolean }) {
  const base = `/servers/${encodeURIComponent(serverId)}`;
  return (
    <Card id="agent">
      <CardHeader
        title="Agent"
        actions={<StatusBadge view={AGENT_STATE[state]} />}
        description={
          <>
            The program on the server that runs deployments and jobs.{" "}
            {relay
              ? "Updating runs one command on the server, which keeps its settings, projects and secrets and does not touch running containers. Uninstalling is a command there too and leaves the containers running."
              : "Updating replaces it over SSH, keeps its settings, projects and secrets, and does not touch running containers. Uninstalling removes it the same way and leaves the containers running."}
          </>
        }
      />
      <CardBody className="grid gap-4">
        <FactRows
          rows={[
            { label: "Running", value: <span className="font-mono text-xs">{running ?? "not reachable"}</span> },
            { label: "This dashboard carries", value: <span className="font-mono text-xs">{carried ?? "unknown"}</span> },
          ]}
        />
        {state === "newer" && <p className="text-[13px] text-muted">This agent is newer than this dashboard. Update the dashboard first; the agent is never replaced by an older one.</p>}
      </CardBody>
      <CardFooter className="justify-start">
        {/* An agent ahead of the dashboard is never replaced by the older one this dashboard carries. */}
        {state !== "newer" && (
          <Button asChild variant={state === "older" ? "primary" : "secondary"}>
            <Link href={`${base}/update`}>
              <ArrowUpCircleIcon /> Update the agent
            </Link>
          </Button>
        )}
        <Button asChild variant="danger-ghost">
          <Link href={`${base}/uninstall`}>
            <PowerOffIcon /> Uninstall the agent
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

function Saved({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-1.5 text-[13px] text-success-text">
      <CheckIcon className="size-4" aria-hidden />
      {children}
    </p>
  );
}

/**
 * The address the domains of a server that connects out must point at. Such a server has no URL to read it from, so it is
 * set here; a project's routes say what record to create once it is.
 */
export function PublicAddressCard({ serverId, current }: { serverId: string; current: string | null }) {
  const [state, action, pending] = useActionState<PublicIpState, FormData>(savePublicIpAction.bind(null, serverId), {});
  return (
    <Card>
      <form action={action} noValidate>
        <CardHeader
          title="Public address"
          description="This server connects out to the dashboard, so Keelson cannot read its address from a URL. Set the IP address its domains must point at: it is what the DNS records Keelson shows (or creates through Cloudflare) contain."
        />
        <CardBody className="grid gap-3">
          <TextField id="publicIp" label="IP address" defaultValue={current ?? ""} placeholder="203.0.113.7" autoComplete="off" mono error={state.error} className="max-w-sm" />
          <StepUpAction error={state.error} />
          {state.error === undefined && state.saved !== undefined && <Saved>{state.saved === "" ? "Cleared." : `Saved: domains of this server point at ${state.saved}.`}</Saved>}
        </CardBody>
        <CardFooter>
          <Button type="submit" variant="primary" loading={pending}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/**
 * The domain New project names a project under on this server (`shop.services.example.com`), so that adding a project asks
 * for no host name. Only a default: it creates no DNS record by itself.
 */
export function ServicesDomainCard({ serverId, current }: { serverId: string; current: string | null }) {
  const [state, action, pending] = useActionState<ServicesDomainState, FormData>(saveServicesDomainAction.bind(null, serverId), {});
  const shown = state.saved !== undefined ? state.saved : current;
  return (
    <Card>
      <form action={action} noValidate>
        <CardHeader
          title="Services domain"
          description={
            <>
              New projects on this server get <span className="font-mono text-fg">&lt;project&gt;.{shown ?? "your-domain"}</span> as their address, filled in for you in New project (you can change it per project). Leave it empty for no default.
            </>
          }
        />
        <CardBody className="grid gap-3">
          <TextField
            id="servicesDomain"
            label="Domain"
            defaultValue={current ?? ""}
            placeholder="services.example.com"
            autoComplete="off"
            mono
            className="max-w-md"
            error={state.error}
            hint="A domain you control and whose DNS can point at this server. Each project needs a record for its name: with Cloudflare connected Keelson creates it, otherwise it tells you what to create."
          />
          <StepUpAction error={state.error} />
          {state.error === undefined && state.saved !== undefined && <Saved>{state.saved === null ? "Cleared: new projects get no default domain." : `Saved: new projects get <project>.${state.saved}.`}</Saved>}
        </CardBody>
        <CardFooter>
          <Button type="submit" variant="primary" loading={pending}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** How the agent reaches this dashboard: reached at an address (direct), connects out and runs services (server), or connects out and serves nothing (machine). */
export type ServerLink = "direct" | "server" | "machine";

/** Forgetting a server removes it from this dashboard only: the agent keeps running. Asks for the name first. */
export function DeleteServerButton({ serverId, name, link = "direct" }: { serverId: string; name: string; link?: ServerLink }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  function remove() {
    setError(null);
    start(async () => {
      try {
        const refused = await deleteServerAction(serverId);
        if (refused?.error) {
          setError(refused.error);
          return;
        }
        // The action redirects; toasts live outside the page, so this one survives the navigation.
        toast.success(toastCopy.removed(name), {
          description: link === "machine" ? "Its connection is revoked; nothing was deleted on the computer." : link === "server" ? "Its connection is revoked; the server keeps running and nothing was deleted on it." : "The server keeps running; only this dashboard forgot it.",
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : toastCopy.failed("removed", name));
      }
    });
  }
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) setError(null);
        setOpen(next);
      }}
      trigger={
        <Button variant="danger">
          <Trash2Icon /> Remove server
        </Button>
      }
      title={`Remove ${name} from the dashboard?`}
      description={
        link === "machine"
          ? "This dashboard forgets the machine and revokes its connection: its agent is refused and stops. Nothing changes on the computer itself. To use it again, connect it with a new code."
          : link === "server"
            ? "This dashboard forgets the server and revokes its connection: its agent is refused. Nothing changes on the server itself: its containers and the sites they serve keep running. To connect it again, run the install command with a new code."
            : "This dashboard forgets the server, its URL and its stored credentials. Nothing changes on the server itself: the agent, its containers and the sites they serve keep running. You can add the server again later with its token."
      }
      confirmLabel="Remove server"
      destructive
      typeToConfirm={name}
      pending={pending}
      error={error}
      onConfirm={remove}
    />
  );
}
