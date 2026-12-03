import { CloudOffIcon } from "lucide-react";
import Link from "next/link";
import type { ServiceView } from "@/contract/types";
import { DeploymentBadge, ServiceStateBadge } from "@/components/kit/status";
import { Version } from "@/components/servers/parts";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardList, CardRow } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { databasesHref } from "@/lib/database-view-core";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { jobsHref } from "@/lib/job-view-core";
import { canRunServices } from "@/lib/machine-core";
import { activityHref, deploymentHref, serverHref, serverTabHref, serviceHref } from "@/lib/nav-core";
import { syncView } from "@/lib/proxy-view-core";
import { serverServices, serviceTitle } from "@/lib/server-containers-core";

// The sections of a server's overview, each reading the fleet cache's snapshot: nothing here asks an agent.

/** How many services the overview lists before it points to the containers page. */
const SHOWN = 6;

/** Is the server fine? Only an agent that does not answer says so here: it blocks everything below. A problem of a service shows on its own row. */
export function StatusSection({ snapshot }: { snapshot: ServerSnapshot }) {
  const settings = `${serverHref(snapshot.server.id)}/settings`;
  if (snapshot.reach === "down") {
    const machine = !canRunServices(snapshot.server);
    return (
      <Callout tone={machine ? "muted" : "danger"} icon={<CloudOffIcon />} title="The agent does not answer" role="alert">
        <span className="font-mono text-xs break-all text-fg">{snapshot.error ?? "No answer."}</span>{" "}
        {snapshot.lastSeen === null ? (
          "This dashboard has never had an answer from it."
        ) : (
          <>
            It last answered <RelativeTime at={snapshot.lastSeen} />.
          </>
        )}{" "}
        {machine ? (
          "A machine that connects out answers again once its agent runs and connects."
        ) : (
          <>
            See <Link href={settings}>the server&apos;s settings</Link> for its address and credentials.
          </>
        )}
      </Callout>
    );
  }
  if (snapshot.reach === "loading") {
    return (
      <Callout tone="muted" role="status" title="Waiting for the agent">
        This dashboard has not heard from this server yet.
      </Callout>
    );
  }
  return null;
}

const firstLine = (text: string | undefined): string => text?.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";

/** The one-line cause under a service that is not fine: what the agent said, or what changed since it started. Nothing for a service that is. */
export function serviceCause(s: ServiceView): string | null {
  switch (s.state) {
    case "down":
    case "degraded":
    case "blocked":
      return firstLine(s.state_reason) || null;
    case "stale":
      return `${s.stale.map((r) => r.name).join(", ")} changed after it started: deploy again`;
    case "unknown":
      return s.last_deployment ? firstLine(s.state_reason) || "Its state is not known" : "Configured, never deployed";
    default:
      return null;
  }
}

const CAUSE_TONE: Partial<Record<ServiceView["state"], string>> = { down: "text-danger-text", blocked: "text-danger-text", degraded: "text-warning-text", stale: "text-warning-text" };

/** The services the projects' files place on this server, each with its state and, when it is not fine, why. Nothing when none is placed here. */
export function ServicesSection({ snapshot }: { snapshot: ServerSnapshot }) {
  const id = snapshot.server.id;
  const services = serverServices(snapshot.projects);
  if (services.length === 0) return null;
  const jobs = services.filter((s) => s.kind === "job").length;
  const databases = services.filter((s) => s.kind === "database").length;
  const notFine = services.filter((s) => s.state !== "live").length;
  // The ones that need a look first, then the order of the files.
  const shown = [...services].sort((a, b) => Number(a.state === "live") - Number(b.state === "live")).slice(0, SHOWN);
  return (
    <Section
      title="Services here"
      description={`${services.length} ${services.length === 1 ? "service" : "services"} across the projects of this server${notFine > 0 ? `, ${notFine} not live` : ""}.`}
      actions={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
          {jobs > 0 && (
            <TextLink href={jobsHref(id)}>
              {jobs} {jobs === 1 ? "job" : "jobs"}
            </TextLink>
          )}
          {databases > 0 && (
            <TextLink href={databasesHref(id)}>
              {databases} {databases === 1 ? "database" : "databases"}
            </TextLink>
          )}
          <TextLink href={serverTabHref(id, "containers")}>All containers</TextLink>
        </div>
      }
    >
      <Card>
        <ul className="divide-y">
          {shown.map((s) => {
            const cause = serviceCause(s);
            return (
              <li key={refKey(s)} className="relative flex items-center gap-3 px-5 py-3 transition-colors hover:bg-raised/50">
                <span className="min-w-0 flex-1">
                  <Link href={serviceHref(s)} className="block truncate text-[13px] font-medium text-fg outline-none after:absolute after:inset-0 hover:text-accent-text focus-visible:underline">
                    {serviceTitle(s)}
                  </Link>
                  {cause && (
                    <span className={`block truncate text-xs ${CAUSE_TONE[s.state] ?? "text-muted"}`} title={cause}>
                      {cause}
                    </span>
                  )}
                </span>
                <span className="hidden max-w-36 sm:inline-flex">
                  <Version value={s.version} />
                </span>
                <ServiceStateBadge state={s.state} />
              </li>
            );
          })}
        </ul>
        {services.length > SHOWN && (
          <div className="rounded-b-xl border-t bg-raised/30 px-5 py-2.5 text-xs text-muted">
            {services.length - SHOWN} more on the{" "}
            <Link href={serverTabHref(id, "containers")} className="font-medium text-accent-text hover:underline">
              containers page
            </Link>
            .
          </div>
        )}
      </Card>
    </Section>
  );
}

/** The three latest deployments of this server, newest first, with the way to all of them. */
export function DeploymentsSection({ snapshot }: { snapshot: ServerSnapshot }) {
  const latest = snapshot.deployments.slice(0, 3);
  if (latest.length === 0) return null;
  return (
    <Section title="Latest deployments" actions={<TextLink href={activityHref({ server: snapshot.server.id })}>All activity</TextLink>}>
      <Card>
        <CardList className="border-t-0">
          {latest.map((d) => (
            <CardRow key={d.id} className="relative flex-wrap gap-y-1 transition-colors hover:bg-raised/50">
              <ICONS.deployment aria-hidden className="size-4 shrink-0 text-faint" />
              <Link href={deploymentHref(d.id)} className="min-w-0 truncate text-[13px] font-medium text-fg outline-none after:absolute after:inset-0 hover:text-accent-text focus-visible:underline">
                {serviceTitle(d)}
              </Link>
              <Version value={d.version} className="hidden sm:inline-flex" />
              <span className="ml-auto flex items-center gap-4">
                <DeploymentBadge status={d.status} trigger={d.trigger} version={d.version} waitingFor={d.waiting_for} />
                <RelativeTime at={d.started_at ?? d.created_at} className="w-20 text-right text-xs text-muted" />
              </span>
            </CardRow>
          ))}
        </CardList>
      </Card>
    </Section>
  );
}

/** The proxy in one line: whether it serves what the agent generates, and how many routes it holds. The Proxy tab has the rest. */
export function ProxySection({ snapshot }: { snapshot: ServerSnapshot }) {
  const proxy = snapshot.proxy;
  if (!proxy) return null;
  const sync = syncView(proxy);
  const down = proxy.routes.filter((r) => !r.running).length;
  return (
    <Section title="Proxy">
      <Card interactive>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
          <ICONS.proxy aria-hidden className="size-4 text-faint" />
          <span className="text-[13px] font-medium text-fg capitalize">{proxy.type}</span>
          <StatusBadge view={sync.status ?? { tone: "muted", label: "Not readable" }} />
          <span className="text-[13px] text-muted tabular">
            {proxy.routes.length} {proxy.routes.length === 1 ? "route" : "routes"}
            {down > 0 && <span className="text-danger-text">, {down} not running</span>}
            {proxy.unrouted.length > 0 && <span className="text-warning-text">, {proxy.unrouted.length} service{proxy.unrouted.length === 1 ? "" : "s"} without a route</span>}
          </span>
          <Link href={serverTabHref(snapshot.server.id, "proxy")} className="ml-auto inline-flex items-center gap-1 text-[13px] font-medium text-accent-text outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:underline">
            Open the proxy
          </Link>
        </div>
      </Card>
    </Section>
  );
}
