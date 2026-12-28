"use client";

import { ArrowUpRightIcon, EllipsisIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { BackupLines, DatabaseKeys, LastTest, useBackups } from "@/components/console/DatabaseBackups";
import { Keys } from "@/components/console/Keys";
import { unitPages, type MenuLink } from "@/components/console/menu-links";
import { LogTail, OperationNow } from "@/components/console/OperationNow";
import { LevelList } from "@/components/console/pane";
import { PutAside } from "@/components/home/AsideControls";
import { splitMessage } from "@/components/home/NeedsAttention";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { lastRunText, nextRunText } from "@/components/jobs/run-text";
import { MayLink, useAccess, useCan } from "@/components/kit/access";
import { WithCode } from "@/components/kit/inline-code";
import { ServerStatusBadge } from "@/components/kit/status";
import { Version } from "@/components/deployments/Version";
import { serviceTabHref } from "@/components/service/nav";
import { LiveLogs } from "@/components/service/LiveLogs";
import { useServiceControls } from "@/components/service/ServiceActions";
import { Badge, StatusBadge, StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import { reachable } from "@/lib/access-core";
import { NO_INTENT } from "@/lib/action-intent-core";
import { refKey } from "@/lib/agent-core";
import type { Alarm, Operation, Unit } from "@/lib/console-core";
import { versionText } from "@/lib/image-ref-core";
import { serverHref, serverTabHref, type ServerTabId } from "@/lib/nav-core";
import { REPLICA_STATES, replicaLabel, replicasSummary } from "@/lib/replicas-core";
import type { ServerRow } from "@/lib/servers-view-core";
import type { StatusView } from "@/lib/status-core";
import { cn } from "@/lib/utils";

/** Opens the menu of what is in the panel, the one of a right click on its line, at a point of the window. */
export type OpenMenu = (x: number, y: number) => void;

function Head({ title, view, where, reason, href, open, pages = [], onMenu, onClose }: { title: string; view: ReactNode; where: ReactNode; reason?: { text: string; tone: StatusView["tone"] }; href: string; open: string; pages?: readonly MenuLink[]; onMenu: OpenMenu; onClose: () => void }) {
  return (
    <header className="shrink-0 border-b px-4 pt-3 pb-3">
      <div className="flex items-center gap-2.5">
        <h2 className="min-w-0 text-base leading-6 font-semibold">
          <Link href={href} aria-label={open} title={open} className="group/title flex min-w-0 items-center gap-1 rounded-sm outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-accent">
            <span className="truncate">{title}</span>
            <ArrowUpRightIcon className="size-3.5 shrink-0 text-faint group-hover/title:text-fg" aria-hidden />
          </Link>
        </h2>
        {view}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Menu of ${title}`}
            aria-haspopup="menu"
            title="Menu, also on a right click"
            onClick={(e) => {
              const at = e.currentTarget.getBoundingClientRect();
              onMenu(at.left, at.bottom + 4);
            }}
          >
            <EllipsisIcon />
          </Button>
          <Button variant="ghost" size="icon-xs" onClick={onClose} aria-label="Close" className="lg:hidden">
            <XIcon />
          </Button>
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-muted">{where}</div>
      {reason && <p className={cn("mt-2 text-[13px] leading-5", reason.tone === "danger" ? "text-danger-text" : reason.tone === "warning" ? "text-warning-text" : "text-muted")}>{reason.text}</p>}
      {pages.length > 0 && (
        <nav aria-label={`Pages of ${title}`} className="mt-3 flex flex-wrap gap-1.5">
          {pages.map((p) => (
            <Button key={p.label} asChild size="xs">
              <Link href={p.href}>
                <p.icon aria-hidden /> {p.label}
              </Link>
            </Button>
          ))}
        </nav>
      )}
    </header>
  );
}

/** The alarms about what is picked that its state does not already say. */
function Alarms({ alarms }: { alarms: readonly Alarm[] }) {
  if (alarms.length === 0) return null;
  return (
    <ul aria-label="Alarms" className="shrink-0 divide-y border-b">
      {alarms.map(({ item }) => {
        const { what, why } = splitMessage(item.message);
        return (
          <li key={item.id} className="flex items-start gap-2.5 py-2 pr-2 pl-4">
            <StatusDot tone={item.severity === "critical" ? "danger" : item.severity === "warning" ? "warning" : "info"} label={item.severity} className="mt-1.5" />
            <div className="min-w-0 flex-1 text-[13px] leading-5">
              <MayLink href={item.actions[0].href} className="font-medium [overflow-wrap:anywhere] hover:underline hover:underline-offset-4">
                {what}
              </MayLink>
              {why && (
                <p className="line-clamp-2 text-xs leading-4 text-muted" title={why}>
                  <WithCode text={why} />
                </p>
              )}
            </div>
            <PutAside id={item.id} name={item.message} />
          </li>
        );
      })}
    </ul>
  );
}

/** Why the last change came to nothing, with the end of its log: what serves is what served before. */
function Failure({ operation: o, alarm }: { operation: Operation; alarm?: Alarm }) {
  return (
    <section aria-label="Last change" className="grid shrink-0 gap-2.5 border-b bg-danger-soft/50 px-4 py-3" data-testid="last-failure">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 text-[13px] leading-5">
          <h3 className="font-medium [overflow-wrap:anywhere]">
            {o.verb} of {o.version ? versionText(o.version) : o.ref.service}: {o.view.label.toLowerCase().replace(/^deploy /, "")}
          </h3>
          <p className="text-xs text-muted">
            {o.title && <span className="block truncate text-[13px] text-fg">{o.title}</span>}
            <RelativeTime at={o.finishedAt ?? o.startedAt} />
            {o.by && `, by ${o.by}`}
          </p>
        </div>
        <Link href={o.href} className="shrink-0 text-xs leading-5 font-medium text-accent-text hover:underline hover:underline-offset-4">
          Steps and log
        </Link>
        {alarm && (
          <span className="-my-1 -mr-2">
            <PutAside id={alarm.item.id} name={alarm.item.message} />
          </span>
        )}
      </div>
      {o.error && <p className="line-clamp-4 text-[13px] leading-5 text-danger-text [overflow-wrap:anywhere]"><WithCode text={o.error} /></p>}
      {o.log && <LogTail key={o.log.id} log={o.log} />}
    </section>
  );
}

function Facts({ rows }: { rows: (readonly [string, ReactNode] | false | undefined)[] }) {
  const shown = rows.filter((r) => r !== false && r !== undefined);
  if (shown.length === 0) return null;
  return (
    <dl className="grid shrink-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-y-2 border-b px-4 py-3 text-[13px] leading-5">
      {shown.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The log of a unit, once the choice rests on it: going through the list opens no stream on the way. */
function UnitLog({ unit }: { unit: Unit }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 350);
    return () => clearTimeout(t);
  }, []);
  const name = refKey(unit.ref);
  if (!ready) return <div className="min-h-56 flex-1 bg-term" />;
  return <LiveLogs compact url={`/api/servers/${encodeURIComponent(unit.serverId)}/services/${encodeURIComponent(name)}/logs?tail=200`} name={name} visits={unit.hosts.length > 0} />;
}

/** What can be done to a unit now. The panel and the menu are drawn from it. */
export function useUnitControls(unit: Unit) {
  return useServiceControls({
    serverId: unit.serverId,
    service: { ...unit.ref, kind: unit.kind, version: unit.version, previous_version: unit.previousVersion, build_on: unit.buildOn, gate: unit.gate },
    actions: unit.reachable ? unit.actions : unit.actions.map((a) => ({ ...a, enabled: false, note: `${unit.serverName} does not answer.` })),
    recent: unit.recent,
    builds: unit.builds,
    targets: unit.targets,
    intent: NO_INTENT,
    latest: unit.reachable ? unit.latest : null,
  });
}

/** A service in the panel: what it does now, everything that can be done to it, and its log to see the effect. */
export function UnitPanel({ unit, operation, failure, alarms, onMenu, onClose }: { unit: Unit; operation?: Operation; failure?: Operation; alarms: readonly Alarm[]; onMenu: OpenMenu; onClose: () => void }) {
  const may = useCan("deploy");
  const { controls, dialogs } = useUnitControls(unit);
  const { run } = unit;
  const access = useAccess();
  const read = useBackups(unit);
  return (
    <>
      <Head
        title={unit.ref.service}
        view={<StatusBadge view={unit.view} />}
        where={
          <>
            <span className="truncate">
              {unit.ref.project} on {unit.serverName}
            </span>
            <Badge tone={unit.ref.env === "production" ? "outline" : "muted"} className={cn(unit.ref.env === "production" && "text-fg")}>
              {unit.ref.env}
            </Badge>
          </>
        }
        reason={unit.reason ? { text: unit.reason, tone: unit.view.tone } : undefined}
        href={run ? run.href : unit.href}
        open={`Open the page of ${unit.ref.service}`}
        pages={unitPages(unit, access)}
        onMenu={onMenu}
        onClose={onClose}
      />
      {operation && <OperationNow key={operation.id} operation={operation} canDeploy={unit.canDeploy} />}
      {may && (controls.length > 0 || run) && (
        <div className="shrink-0 border-b px-4 py-3">
          {run?.kind === "backup" ? <DatabaseKeys unit={unit} run={run} read={read} /> : run ? <RunJobButton serverId={unit.serverId} service={unit.ref} kind={run.kind} blocked={run.blocked} canDeploy={unit.canDeploy} variant="primary" size="md" /> : <Keys controls={controls} label={`Controls of ${unit.ref.service}`} lead={unit.view.tone === "danger" && controls.some((c) => c.id === "rollback" && c.enabled) ? "rollback" : "deploy"} />}
        </div>
      )}
      {dialogs}
      {failure && <Failure key={failure.id} operation={failure} alarm={alarms.find((a) => a.item.kind === "deployment")} />}
      <Alarms alarms={alarms.filter((a) => a.item.kind !== "service" && a.item.kind !== "approval" && !(failure && a.item.kind === "deployment"))} />
      <Facts
        rows={[
          !!unit.version && [
            "Serves",
            <span key="v" className="grid gap-0.5">
              <Version value={unit.version} />
              {unit.commit && <span className="[overflow-wrap:anywhere]">{unit.commit.title}</span>}
            </span>,
          ],
          !!unit.previousVersion && ["Before", <Version key="p" value={unit.previousVersion} />],
          !!unit.changedAt && !run && [
            "Changed",
            <span key="c">
              <RelativeTime at={unit.changedAt} />
              {unit.changedBy && `, by ${unit.changedBy}`}
            </span>,
          ],
          unit.hosts.length > 0 && [
            "Answers on",
            <span key="h" className="grid">
              {unit.hosts.slice(0, 4).map((h) => (
                <a key={h} href={`https://${h}`} target="_blank" rel="noreferrer" className="truncate text-accent-text hover:underline hover:underline-offset-4">
                  {h}
                </a>
              ))}
              {unit.hosts.length > 4 && <span className="text-faint">{unit.hosts.length - 4} more</span>}
            </span>,
          ],
          !!unit.replicas && [
            "Replicas",
            <span key="r" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {unit.replicas.items.map((r) => (
                <span key={r.container} className="inline-flex items-center gap-1.5 tabular">
                  <StatusDot tone={REPLICA_STATES[r.state].tone} label={REPLICA_STATES[r.state].label} />
                  {replicaLabel(r.container)}
                </span>
              ))}
              <span className="text-muted">{replicasSummary(unit.replicas)}</span>
            </span>,
          ],
          !!run && [run.kind === "job" ? "Last run" : "Last backup", <span key="l">{lastRunText(run.lastRun && { status: run.lastRun.status, started_at: run.lastRun.startedAt })}{run.lastRun?.detail && <span className="block text-xs text-muted">{run.lastRun.detail}</span>}</span>],
          !!run && ["Next", <span key="n">{nextRunText({ next_run: run.nextRun })}</span>],
          !!run?.schedule && ["Schedule", <span key="s" className="font-mono text-xs">{run.schedule}</span>],
          !!read.facts?.info.backups && ["Restore test", <LastTest key="t" facts={read.facts} />],
        ]}
      />
      {run?.kind === "backup" && <BackupLines unit={unit} href={`${run.href}#backups`} read={read} />}
      {unit.logs && unit.reachable ? (
        <UnitLog key={`${unit.key}:${unit.changedAt ?? ""}`} unit={unit} />
      ) : (
        unit.kind === "container" && (
          <p className="px-4 py-4 text-[13px] text-muted">
            {unit.reachable ? "Its container does not run: there is no log to follow." : "Its log cannot be read while the server does not answer."}{" "}
            <Link href={serviceTabHref(unit.ref, "logs")} className="font-medium text-accent-text hover:underline hover:underline-offset-4">
              Past logs
            </Link>
          </p>
        )
      )}
    </>
  );
}

const WAYS: { tab: ServerTabId; label: string; hint: string; icon: keyof typeof ICONS; machine?: true }[] = [
  { tab: "containers", label: "Services", hint: "What stays up there", icon: "service" },
  { tab: "images", label: "Images", hint: "What takes the disk, and the clean-up", icon: "project" },
  { tab: "databases", label: "Databases", hint: "Backups, restores, passwords", icon: "database" },
  { tab: "jobs", label: "Jobs", hint: "Runs and schedules", icon: "job" },
  { tab: "proxy", label: "Proxy", hint: "Routes and certificates", icon: "proxy" },
  { tab: "system", label: "System", hint: "Health of the machine", icon: "cpu", machine: true },
];

/** A server in the panel: its levels against their normal range, what is wrong, and where to act on it. */
export function ServerPanel({ row, alarms, onMenu, onClose }: { row: ServerRow; alarms: readonly Alarm[]; onMenu: OpenMenu; onClose: () => void }) {
  const access = useAccess();
  return (
    <>
      <Head
        title={row.name}
        view={<ServerStatusBadge reach={row.reach} machine={row.machine} attention={row.reach === "up" ? row.verdict : undefined} />}
        where={
          <>
            {row.version && <span>Agent {row.version}</span>}
            {row.readOnly && <Badge tone="outline">Read-only</Badge>}
            {row.updateAvailable && reachable(access, `${serverHref(row.id)}/update`) && (
              <Link href={`${serverHref(row.id)}/update`} className="font-medium text-accent-text hover:underline hover:underline-offset-4">
                Update the agent
              </Link>
            )}
          </>
        }
        reason={row.reach === "down" && row.reason ? { text: row.reason, tone: "danger" } : undefined}
        href={serverHref(row.id)}
        open={`Open the page of ${row.name}`}
        onMenu={onMenu}
        onClose={onClose}
      />
      <Alarms alarms={alarms.filter((a) => a.unit === undefined)} />
      {row.reach === "up" && (row.load || row.memory || row.disk) && (
        <div className="shrink-0 border-b px-4 py-3.5">
          <LevelList row={row} />
        </div>
      )}
      <nav aria-label={`Pages of ${row.name}`} className="grid grid-cols-2 gap-2 px-4 py-3">
        {WAYS.filter((w) => (!row.machine || w.machine) && reachable(access, serverTabHref(row.id, w.tab))).map((w) => {
          const Icon = ICONS[w.icon];
          return (
            <Link key={w.tab} href={serverTabHref(row.id, w.tab)} className="rounded-md bg-overlay/60 px-3 py-2 shadow-key transition-colors outline-none hover:bg-overlay focus-visible:ring-2 focus-visible:ring-accent">
              <span className="flex items-center gap-2 text-[13px] leading-5 font-medium">
                <Icon className="size-3.5 text-faint" aria-hidden />
                {w.label}
              </span>
              <span className="narrow block truncate text-xs leading-4 text-muted">{w.hint}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
