import { LockIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { DeploymentBadge } from "@/components/kit/status";
import { VersionChip } from "@/components/kit/version";
import { changedAt, chipOf, elsewhereServer, KIND_LABEL, mainCell, serviceLink } from "@/components/projects/project-model";
import { Badge, StatusDot } from "@/components/ui/badge";
import { Card, CardHeader, CardList } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { DeploymentSummary, ServiceView } from "@/contract/types";
import { deploymentHref, projectTabHref } from "@/lib/nav-core";
import { environmentColumns, serviceRows, type ServiceRow } from "@/lib/project-view-core";
import type { FleetProject, Placement } from "@/lib/projects-core";
import { serviceStatus, type Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TEXT: Record<Tone, string> = { success: "text-success-text", warning: "text-warning-text", danger: "text-danger-text", info: "text-info-text", muted: "text-muted" };

/**
 * The home of a project: what needs doing first (a file not in force, issues, services to deploy again), then a card per
 * service with a row per environment (its state, the version that serves as a link to the service, since when, and in one
 * line why it is not fine), then the latest deployments.
 */
export function ServicesTab({ project, placement, deployments = [] }: { project: FleetProject; placement: Placement; deployments?: readonly DeploymentSummary[] }) {
  const rows = serviceRows(placement);
  const envs = environmentColumns(placement);
  const p = placement.project;
  const stale = p.services.filter((s) => s.stale.length > 0);
  const configHref = projectTabHref(p.name, "config");
  const latest = [...deployments].sort((a, b) => (b.finished_at ?? b.started_at ?? b.created_at).localeCompare(a.finished_at ?? a.started_at ?? a.created_at)).slice(0, 5);
  return (
    <div className="space-y-10">
      {(p.error || p.issues.length > 0 || stale.length > 0) && (
        <div className="space-y-3">
          {p.error && (
            <Callout tone="danger" title="The file on disk is not in force" actions={<ConfigLink href={configHref} />}>
              {p.error} The services keep running what the last valid file said.
            </Callout>
          )}
          {!p.error && p.issues.length > 0 && (
            <Callout tone={p.issues.some((i) => i.severity === "error") ? "danger" : "warning"} title={`${p.issues.length} issue${p.issues.length === 1 ? "" : "s"} in the project's file`} actions={<ConfigLink href={configHref} />}>
              {p.issues[0].message}
              {p.issues.length > 1 ? ` (and ${p.issues.length - 1} more)` : ""}
            </Callout>
          )}
          {stale.length > 0 && (
            <Callout tone="warning" icon={<RefreshCwIcon />} title={`${stale.length} service${stale.length === 1 ? "" : "s"} must be deployed again`}>
              {stale.map((s) => `${s.service}@${s.env}`).join(", ")}: {stale.length === 1 ? "a secret or a connection it takes changed" : "secrets or connections they take changed"} since {stale.length === 1 ? "it was" : "they were"} deployed.
            </Callout>
          )}
        </div>
      )}
      <Section title="Services" description={rows.length > 0 ? `What runs in each environment on ${placement.server.name}.` : undefined}>
        {rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ICONS.services />}
              title="No services yet"
              description="This project's file declares none. Add one in Configuration: a container, a static site, a job or a database."
              actions={<ConfigLink href={configHref} label="Open Configuration" />}
            />
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {rows.map((row) => (
              <ServiceCard key={row.service} row={row} envs={envs} project={project} placement={placement} />
            ))}
          </div>
        )}
      </Section>
      {latest.length > 0 && (
        <Section title="Latest deployments" actions={<TextLink href={projectTabHref(p.name, "activity")} className="text-[13px]">All of them</TextLink>}>
          <Card>
            <ul className="divide-y">
              {latest.map((d) => (
                <li key={d.id} className="relative flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 transition-colors hover:bg-raised/50">
                  <DeploymentBadge status={d.status} waitingFor={d.waiting_for} trigger={d.trigger} version={d.version} plain />
                  <RowLink href={deploymentHref(d.id, placement.server.id)} className="text-[13px]">
                    {d.service}
                    <span className="font-normal text-muted">@{d.env}</span>
                  </RowLink>
                  <VersionChip {...chipOf(d.version)} />
                  <RelativeTime at={d.finished_at ?? d.started_at ?? d.created_at} className="relative z-10 ml-auto text-xs text-muted" />
                </li>
              ))}
            </ul>
          </Card>
        </Section>
      )}
    </div>
  );
}

function ConfigLink({ href, label = "Open the file" }: { href: string; label?: string }) {
  return (
    <Link href={href} className="inline-flex items-center gap-1 rounded-sm text-[13px] font-medium whitespace-nowrap text-fg hover:underline">
      {label}
    </Link>
  );
}

function ServiceCard({ row, envs, project, placement }: { row: ServiceRow; envs: string[]; project: FleetProject; placement: Placement }) {
  const main = mainCell(row.cells, envs);
  return (
    <Card data-service={row.service} className="flex flex-col">
      <CardHeader
        title={
          main ? (
            <Link href={serviceLink(main, project, placement.server.id)} className="rounded-sm hover:text-accent-text">
              {row.service}
            </Link>
          ) : (
            row.service
          )
        }
        actions={<Badge tone="outline">{KIND_LABEL[row.kind]}</Badge>}
      />
      <CardList>
        {envs.map((env) => (
          <EnvRow key={env} env={env} service={row.cells[env]} project={project} placement={placement} name={row.service} />
        ))}
      </CardList>
    </Card>
  );
}

function EnvRow({ env, service: s, project, placement, name }: { env: string; service: ServiceView | undefined; project: FleetProject; placement: Placement; name: string }) {
  if (!s) {
    const other = elsewhereServer(project, placement, env);
    return (
      <li className="flex items-center gap-3 px-5 py-3 text-[13px]">
        <span aria-hidden className="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1px_var(--line-strong)]" />
        <span className="w-24 shrink-0 truncate text-muted">{env}</span>
        {other ? (
          <span className="text-muted">
            Runs on{" "}
            {other.id ? (
              <TextLink href={`${projectTabHref(project.name, "services")}?server=${encodeURIComponent(other.id)}`}>{other.name}</TextLink>
            ) : (
              <span className="font-medium text-fg">{other.name}</span>
            )}
          </span>
        ) : (
          <span className="text-faint">Not in {env}</span>
        )}
      </li>
    );
  }
  const view = serviceStatus(s.state);
  const at = changedAt(s);
  return (
    <li data-env={env} className="relative px-5 py-3 transition-colors hover:bg-raised/50">
      <div className="flex min-w-0 items-center gap-3">
        <StatusDot tone={view.tone} live={view.live} />
        <span className="w-24 shrink-0 truncate text-[13px] text-fg">{env}</span>
        <RowLink href={serviceLink(s, project, placement.server.id)} aria-label={`${name} in ${env}: ${s.version ? `version ${s.version}` : "not deployed"}, ${view.label}`} className="min-w-0">
          {s.version ? <VersionChip {...chipOf(s.version)} /> : <span className="text-[13px] font-normal text-muted">Not deployed</span>}
        </RowLink>
        {s.gate === "manual" && (
          <span title="Deployments wait for an approval" className="text-faint">
            <LockIcon className="size-3.5" aria-label="Deployments wait for an approval" />
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs">
          {view.tone !== "success" && <span className={cn("font-medium", TEXT[view.tone])}>{view.label}</span>}
          {at && <RelativeTime at={at} className="relative z-10 hidden text-muted sm:inline" />}
        </span>
      </div>
      {(s.state_reason || s.stale.length > 0) && (
        <div className="mt-1 space-y-0.5 pl-5 text-xs">
          {s.state_reason && (
            <p title={s.state_reason} className={cn("truncate", TEXT[view.tone === "success" ? "muted" : view.tone])}>
              {s.state_reason}
            </p>
          )}
          {s.stale.length > 0 && (
            <p className="truncate text-warning-text">
              Deploy again: {s.stale.map((r) => r.name).join(", ")} changed
            </p>
          )}
        </div>
      )}
    </li>
  );
}
