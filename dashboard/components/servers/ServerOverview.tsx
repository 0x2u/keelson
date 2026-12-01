import Link from "next/link";
import { Fact, Facts, Ledger, LedgerRow, Section, TEXT_LINK } from "@/components/servers/ledger";
import { InlineLink } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { Notice } from "@/components/states";
import { DeploymentBadge, ServiceStateBadge, StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { refKey } from "@/lib/agent-core";
import { agentUpdate, offersUpdate } from "@/lib/agent-binaries-core";
import { databasesHref } from "@/lib/database-view-core";
import type { ServiceView } from "@/contract/types";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { formatBytes, shortRef } from "@/lib/format";
import { jobsHref } from "@/lib/job-view-core";
import { activityHref, deploymentHref, serverHref, serverTabHref, serviceHref } from "@/lib/nav-core";
import { syncView } from "@/lib/proxy-view-core";
import { buildView, platformFacts, storageRows } from "@/lib/server-overview-core";
import { serverServices, serviceTitle } from "@/lib/server-containers-core";

// The sections of a server's overview, each reading the fleet cache's snapshot: nothing here asks an agent.

/** How many services the overview lists before it points to the full page. */
const SHOWN = 6;

/** Is the server fine? Only an agent that does not answer says so here: it blocks everything below. A problem of a service shows on its own row. */
export function StatusSection({ snapshot }: { snapshot: ServerSnapshot }) {
  if (snapshot.reach === "down") {
    return (
      <Notice title="The agent does not answer">
        {snapshot.error ?? "No answer."} {snapshot.lastSeen === null ? "This dashboard has never had an answer from it." : <>It last answered <RelativeTime at={snapshot.lastSeen} />.</>} See{" "}
        <InlineLink href={`${serverHref(snapshot.server.id)}/settings`}>the server&apos;s settings</InlineLink> for its address and credentials.
      </Notice>
    );
  }
  if (snapshot.reach === "loading") return <p className="text-sm text-muted-foreground">Waiting for the agent: this dashboard has not heard from this server yet.</p>;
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

/** The services the projects' files place on this server, each with its state and, when it is not fine, why. Nothing when none is placed here. */
export function ServicesSection({ snapshot }: { snapshot: ServerSnapshot }) {
  const id = snapshot.server.id;
  const services = serverServices(snapshot.projects);
  if (services.length === 0) return null;
  const jobs = services.filter((s) => s.kind === "job").length;
  const databases = services.filter((s) => s.kind === "database").length;
  const action = (
    <>
      {jobs > 0 && (
        <Link href={jobsHref(id)} className={TEXT_LINK}>
          {jobs} {jobs === 1 ? "job" : "jobs"}
        </Link>
      )}
      {databases > 0 && (
        <Link href={databasesHref(id)} className={TEXT_LINK}>
          {databases} {databases === 1 ? "database" : "databases"}
        </Link>
      )}
      <Link href={`${serverHref(id)}/containers`} className={TEXT_LINK}>
        All containers
      </Link>
    </>
  );
  return (
    <Section title="Services here" action={action}>
      <Ledger>
        {services.slice(0, SHOWN).map((s) => {
          const cause = serviceCause(s);
          return (
            <LedgerRow key={refKey(s)} className="justify-between">
              <span className="min-w-0">
                <Link href={serviceHref(s)} className={`${TEXT_LINK} block truncate`}>
                  {serviceTitle(s)}
                </Link>
                {cause && <span className="block truncate text-xs text-muted-foreground" title={cause}>{cause}</span>}
              </span>
              <span className="flex items-center gap-4">
                <ServiceStateBadge state={s.state} />
                <span className="hidden w-20 text-right font-mono text-xs text-muted-foreground tabular sm:inline">{s.version ? shortRef(s.version) : "Not deployed"}</span>
              </span>
            </LedgerRow>
          );
        })}
        {services.length > SHOWN && <LedgerRow className="text-xs text-muted-foreground">{services.length - SHOWN} more on the containers page.</LedgerRow>}
      </Ledger>
    </Section>
  );
}

/** The three latest deployments of this server, newest first, with the way to all of them. */
export function DeploymentsSection({ snapshot }: { snapshot: ServerSnapshot }) {
  const latest = snapshot.deployments.slice(0, 3);
  if (latest.length === 0) return null;
  return (
    <Section
      title="Latest deployments"
      action={
        <Link href={activityHref({ server: snapshot.server.id })} className={TEXT_LINK}>
          All activity
        </Link>
      }
    >
      <Ledger>
        {latest.map((d) => (
          <LedgerRow key={d.id} className="justify-between">
            <span className="flex min-w-0 items-baseline gap-3">
              <Link href={deploymentHref(d.id)} className={`${TEXT_LINK} truncate`}>
                {serviceTitle(d)}
              </Link>
              <span className="font-mono text-xs text-muted-foreground">{shortRef(d.version)}</span>
            </span>
            <span className="flex items-center gap-4">
              <DeploymentBadge status={d.status} trigger={d.trigger} version={d.version} waitingFor={d.waiting_for} />
              <span className="w-24 text-right text-muted-foreground">
                <RelativeTime at={d.started_at ?? d.created_at} />
              </span>
            </span>
          </LedgerRow>
        ))}
      </Ledger>
    </Section>
  );
}

/** The build queue: one line unless it is busy; builds are shared by the deployments that build and by other servers' pipelines. */
export function BuildSection({ snapshot }: { snapshot: ServerSnapshot }) {
  if (!snapshot.system) return null;
  const build = buildView(snapshot.system.build);
  const busy = build.running > 0 || build.queued > 0;
  return (
    <Section title="Build queue">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <StatusBadge view={{ tone: build.tone, label: build.text }} />
        <span className="text-muted-foreground tabular">
          {build.parallel} at once, {build.queueCapacity} may wait
        </span>
      </div>
      {busy && (
        <Facts>
          {build.limits.map((l) => (
            <Fact key={l.label} label={l.label}>
              <span className="tabular">{l.value}</span>
            </Fact>
          ))}
        </Facts>
      )}
    </Section>
  );
}

/** What the agent keeps, by kind, and for how long: nothing is kept forever. */
export function StorageSection({ snapshot }: { snapshot: ServerSnapshot }) {
  if (!snapshot.system) return null;
  const { storage } = snapshot.system;
  return (
    <Section title="Storage and retention">
      <div className="overflow-hidden rounded-lg border bg-card [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Kept</TableHead>
              <TableHead className="text-right">Size</TableHead>
              <TableHead>For</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {storageRows(storage).map((r) => (
              <TableRow key={r.label}>
                <TableCell>{r.label}</TableCell>
                <TableCell className="text-right tabular">{r.bytes === undefined ? <span className="text-muted-foreground">in the database</span> : formatBytes(r.bytes)}</TableCell>
                <TableCell className="min-w-40 whitespace-normal text-muted-foreground">{r.retention}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {storage.tables.length > 0 && (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            Largest tables of the agent&apos;s database: {storage.tables.slice(0, 3).map((t) => `${t.name} ${formatBytes(t.bytes)}`).join(", ")}.
          </p>
        )}
      </div>
    </Section>
  );
}

/** The machine, the engine and the agent: what it runs on, and whether its agent can be updated from this dashboard. */
export function PlatformSection({ snapshot, bundledVersion, machine }: { snapshot: ServerSnapshot; bundledVersion: string | null; machine: boolean }) {
  if (!snapshot.system || !snapshot.info) return null;
  const update = machine ? "unknown" : agentUpdate(snapshot.info.version, bundledVersion);
  return (
    <Section
      title="Platform"
      action={
        offersUpdate(update) ? (
          <Link href={`${serverHref(snapshot.server.id)}/update`} className={TEXT_LINK}>
            Agent update available
          </Link>
        ) : update === "newer" ? (
          <span className="text-muted-foreground">Agent newer than this dashboard</span>
        ) : undefined
      }
    >
      <Facts>
        {platformFacts(snapshot.system, snapshot.info).map((f) => (
          <Fact key={f.label} label={f.label}>
            <span className="font-mono text-xs">{f.value}</span>
          </Fact>
        ))}
        <Fact label="Running since">
          <RelativeTime at={snapshot.info.started_at} />
        </Fact>
      </Facts>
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
    <Section
      title="Proxy"
      action={
        <Link href={serverTabHref(snapshot.server.id, "proxy")} className={TEXT_LINK}>
          Open the proxy
        </Link>
      }
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <StatusBadge view={sync.status ?? { tone: "muted", label: "Not readable" }} />
        <span className="text-muted-foreground tabular">
          {proxy.routes.length} {proxy.routes.length === 1 ? "route" : "routes"}
          {down > 0 && `, ${down} not running`}
          {proxy.unrouted.length > 0 && `, ${proxy.unrouted.length} service${proxy.unrouted.length === 1 ? "" : "s"} without a route`}
        </span>
      </div>
    </Section>
  );
}
