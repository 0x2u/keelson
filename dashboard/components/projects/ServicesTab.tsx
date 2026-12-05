import { RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { DatabasesTable } from "@/components/databases/DatabasesTable";
import { JobsTable } from "@/components/jobs/JobsTable";
import { DeploymentBadge } from "@/components/kit/status";
import { VersionChip } from "@/components/kit/version";
import { changedAt, chipOf, serviceLink } from "@/components/projects/project-model";
import { ServicePipelines } from "@/components/projects/ServicePipelines";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { DeploymentSummary } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { databaseRows } from "@/lib/database-view-core";
import { jobRows } from "@/lib/job-view-core";
import { deploymentHref, projectTabHref } from "@/lib/nav-core";
import type { LastPipeline, ProjectDocument } from "@/lib/project-pipeline-data";
import { servicePipeline, type ServicePipeline } from "@/lib/project-pipeline-core";
import { environmentColumns } from "@/lib/project-view-core";
import type { FleetProject, Placement } from "@/lib/projects-core";
import { serviceSource } from "@/lib/stage-edit-core";

/**
 * The home of a project: what needs doing first (a file not in force, issues, services to deploy again), then the pipeline
 * of each service that is built and rolled out, its jobs, its databases, and the latest deployments.
 */
export function ServicesTab({ project, placement, last, deployments, canDeploy, file }: { project: FleetProject; placement: Placement; last: ReadonlyMap<string, LastPipeline>; deployments: readonly DeploymentSummary[]; canDeploy: boolean; file?: ProjectDocument }) {
  const p = placement.project;
  const server = placement.server;
  const stale = p.services.filter((s) => s.stale.length > 0);
  const configHref = projectTabHref(p.name, "config");
  const envs = environmentColumns(placement);
  const rank = (env: string) => (envs.includes(env) ? envs.indexOf(env) : envs.length);
  const pipelines = p.services
    .filter((s) => envs.includes(s.env) && !s.build_only)
    .sort((a, b) => rank(a.env) - rank(b.env))
    .flatMap((s) => {
      const lp = last.get(refKey(s));
      const at = changedAt(s);
      const one = servicePipeline(s, { server: server.name, source: p.source, ...(lp ? { last: lp.pipeline, lastHref: lp.href } : {}), ...(at ? { changedAt: at } : {}) });
      return one ? [one] : [];
    });
  const jobs = jobRows([p]);
  const databases = databaseRows([p]);
  // A server that only builds a service (build.on) holds its file and runs none of it: the pipeline is where it runs.
  const builtHere = p.services.filter((s) => s.build_only);
  const runner = builtHere.length > 0 ? project.placements.find((pl) => pl.server.id !== server.id && pl.project.services.some((s) => !s.build_only)) : undefined;
  const latest = [...deployments].sort((a, b) => (b.finished_at ?? b.started_at ?? b.created_at).localeCompare(a.finished_at ?? a.started_at ?? a.created_at)).slice(0, 5);
  const hrefOf = (sp: ServicePipeline) => serviceLink({ project: p.name, service: sp.service, env: sp.env }, project, server.id);
  const editHref = (line?: number) => `${configHref}?${new URLSearchParams({ ...(project.placements.length > 1 ? { server: server.id } : {}), ...(line ? { line: String(line) } : {}) })}`;
  // The forms of the stages start from the file as written; without it (unreadable, or no right to write) there are none.
  const edit =
    canDeploy && file
      ? {
          serverId: server.id,
          project: p.name,
          baseHash: file.hash,
          sourceOf: (sp: ServicePipeline) => serviceSource(file.doc, sp.service, sp.env, sp.kind, sp.stages.some((st) => st.hosts.length > 0)),
        }
      : undefined;

  return (
    <div className="space-y-10">
      {(p.error || p.issues.length > 0 || stale.length > 0 || runner) && (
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
          {runner && (
            <Callout tone="muted" title={`${server.name} builds ${builtHere.map((s) => s.service).join(", ")} for ${runner.server.name}`} actions={<ConfigLink href={`${projectTabHref(p.name, "services")}?server=${encodeURIComponent(runner.server.id)}`} label={`Pipeline on ${runner.server.name}`} />} />
          )}
        </div>
      )}
      {pipelines.length === 0 && jobs.length === 0 && databases.length === 0 && !runner && (
        <Card>
          <EmptyState
            icon={<ICONS.services />}
            title="No services yet"
            description="This project's file declares none. Add one in Configuration: a container, a static site, a job or a database."
            actions={<ConfigLink href={configHref} label="Open Configuration" />}
          />
        </Card>
      )}
      {pipelines.length > 0 && (
        <Section title="Pipelines" description={`From what starts a deployment to what serves, on ${server.name}. Each stage opens its last run.`}>
          <ServicePipelines pipelines={pipelines} hrefOf={hrefOf} editHref={editHref} edit={edit} />
        </Section>
      )}
      {jobs.length > 0 && (
        <Section title="Jobs">
          <JobsTable serverId={server.id} rows={jobs} canDeploy={canDeploy} />
        </Section>
      )}
      {databases.length > 0 && (
        <Section title="Databases">
          <DatabasesTable serverId={server.id} rows={databases} canDeploy={canDeploy} tests={false} />
        </Section>
      )}
      {latest.length > 0 && (
        <Section title="Latest deployments" actions={<TextLink href={projectTabHref(p.name, "activity")} className="text-[13px]">All of them</TextLink>}>
          <Card>
            <ul className="divide-y">
              {latest.map((d) => (
                <li key={d.id} className="relative flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3 transition-colors hover:bg-raised/50">
                  <DeploymentBadge status={d.status} waitingFor={d.waiting_for} trigger={d.trigger} version={d.version} plain />
                  <RowLink href={deploymentHref(d.id, server.id)} className="text-[13px]">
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
