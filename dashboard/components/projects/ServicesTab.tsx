import { RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { DatabasesTable } from "@/components/databases/DatabasesTable";
import { JobsTable } from "@/components/jobs/JobsTable";
import { changedAt, serviceLink } from "@/components/projects/project-model";
import { BackupsEditButton, JobEditButton, NewServiceButton, type JobContext } from "@/components/projects/ServiceEditors";
import { ServicePipelines } from "@/components/projects/ServicePipelines";
import { ContainerMenu } from "@/components/service/ContainerControls";
import { ContainerUsage } from "@/components/service/ContainerUsage";
import { serviceTabHref } from "@/components/service/nav";
import { Card } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import type { ConnectionView } from "@/contract/types";
import { refKey } from "@/lib/agent-core";
import { databaseRows } from "@/lib/database-view-core";
import { jobRows } from "@/lib/job-view-core";
import { projectTabHref } from "@/lib/nav-core";
import type { LastPipeline, ProjectDocument } from "@/lib/project-pipeline-data";
import { servicePipeline, type ServicePipeline } from "@/lib/project-pipeline-core";
import { environmentColumns } from "@/lib/project-view-core";
import { joinsNetwork, likelyUsers } from "@/lib/given-address-core";
import { databaseUsers, likelyDatabaseUsers } from "@/lib/managed-database-core";
import { redisUsers } from "@/lib/redis-core";
import type { FleetProject, Placement } from "@/lib/projects-core";
import { serviceStats } from "@/lib/server-data";
import { declaredSecrets, serviceNames, serviceVariables, type BackupTarget } from "@/lib/service-edit-core";
import { serviceSource } from "@/lib/stage-edit-core";

/**
 * The home of a project: what needs doing first (a file not in force, issues, services to deploy again), then its services,
 * each with its container's log and controls and opening on its pipeline, its jobs and its databases. With the file at hand and the right to deploy, a job, the backups
 * of a database and a new service are edited here too (`connections`: the server's, for a backup's destination).
 */
export function ServicesTab({ project, placement, last, canDeploy, file, connections, imageUpdates, redis, mysql, backupTarget }: { project: FleetProject; placement: Placement; last: ReadonlyMap<string, LastPipeline>; canDeploy: boolean; file?: ProjectDocument; connections: readonly ConnectionView[]; imageUpdates?: boolean; /** The agent can give a service the address of a Redis. */ redis?: boolean; /** The agent runs a MySQL. */ mysql?: boolean; backupTarget?: BackupTarget }) {
  const p = placement.project;
  const server = placement.server;
  const stale = p.services.filter((s) => s.stale.length > 0);
  const configHref = projectTabHref(p.name, "config");
  const envs = environmentColumns(placement);
  const rank = (env: string) => (envs.includes(env) ? envs.indexOf(env) : envs.length);
  const all = p.services
    .filter((s) => envs.includes(s.env) && !s.build_only)
    .sort((a, b) => rank(a.env) - rank(b.env))
    .flatMap((s) => {
      const lp = last.get(refKey(s));
      const at = changedAt(s);
      const one = servicePipeline(s, { server: server.name, source: p.source, routes: p.routes, ...(lp ? { last: lp.pipeline, lastHref: lp.href } : {}), ...(at ? { changedAt: at } : {}) });
      return one ? [one] : [];
    });
  // The pipeline of a job that runs the project's code is with the jobs.
  const pipelines = all.filter((sp) => sp.kind !== "job");
  const jobPipelines = all.filter((sp) => sp.kind === "job");
  const jobs = jobRows([p]);
  const databases = databaseRows([p]);
  // A server that only builds a service (build.on) holds its file and runs none of it: the pipeline is where it runs.
  const builtHere = p.services.filter((s) => s.build_only);
  const runner = builtHere.length > 0 ? project.placements.find((pl) => pl.server.id !== server.id && pl.project.services.some((s) => !s.build_only)) : undefined;
  const hrefOf = (sp: ServicePipeline) => serviceLink({ project: p.name, service: sp.service, env: sp.env }, project, server.id);
  const editHref = (line?: number) => `${configHref}?${new URLSearchParams({ ...(project.placements.length > 1 ? { server: server.id } : {}), ...(line ? { line: String(line) } : {}) })}`;
  const held = project.placements.length > 1 ? server.id : undefined;
  const container = (sp: ServicePipeline) => {
    const s = p.services.find((x) => x.service === sp.service && x.env === sp.env);
    if (s?.kind !== "container") return null;
    return (
      <>
        {s.state !== "stopped" && s.version !== undefined && (
          <span className="w-36 text-right text-xs text-muted max-lg:hidden">
            <Suspense>
              <ContainerUsage history={serviceStats(server.id, refKey(s))} />
            </Suspense>
          </span>
        )}
        <span className="flex items-center">
          <ContainerMenu serverId={server.id} service={s} canDeploy={canDeploy} logsHref={serviceTabHref(s, "logs", held)} metricsHref={serviceTabHref(s, "metrics", held)} />
        </span>
      </>
    );
  };
  // The forms of the stages start from the file as written; without it (unreadable, or no right to write) there are none.
  const edit =
    canDeploy && file
      ? {
          serverId: server.id,
          project: p.name,
          baseHash: file.hash,
          sourceOf: (sp: ServicePipeline) => {
            const source = serviceSource(file.doc, sp.service, sp.env, sp.kind, sp.routed);
            return source && { ...source, imageUpdates };
          },
        }
      : undefined;
  // So do the forms of a job, of a database's backups and of a new service.
  const doc = edit && file?.doc;
  const notRunning = new Set([...serviceNames(doc, "job"), ...serviceNames(doc, "database")]);
  const context: JobContext = {
    hasSource: p.source !== undefined,
    secrets: declaredSecrets(doc),
    databases: serviceNames(doc, "database"),
    variables: Object.fromEntries(
      serviceNames(doc)
        .filter((n) => !notRunning.has(n))
        .map((n) => [n, serviceVariables(doc, n)]),
    ),
    ...(redis ? { redis: { users: redisUsers(doc), likely: likelyUsers(doc, redisUsers(doc)), joinsNetwork: joinsNetwork(doc) } } : {}),
    managed: { users: databaseUsers(doc), likely: likelyDatabaseUsers(doc), mysql: mysql === true },
  };
  const s3 = connections.filter((c) => c.type === "s3" && c.defined).map((c) => c.name);
  const newService = edit && <NewServiceButton serverId={edit.serverId} project={edit.project} baseHash={edit.baseHash} existing={serviceNames(doc)} environments={envs} context={context} backupTarget={backupTarget} />;
  // The button goes in the head of the first section shown: the one at the top of the page.
  const newIn = pipelines.length > 0 ? "pipelines" : jobs.length > 0 ? "jobs" : "databases";

  return (
    <div className="space-y-8">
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
            description={newService ? "This project's file declares none. Add a container, a static site, a job or a database." : "This project's file declares none. Add one in Configuration: a container, a static site, a job or a database."}
            actions={
              <>
                {newService}
                <ConfigLink href={configHref} label="Open Configuration" />
              </>
            }
          />
        </Card>
      )}
      {pipelines.length > 0 && (
        <Section title="Services" actions={newService}>
          <ServicePipelines pipelines={pipelines} hrefOf={hrefOf} editHref={editHref} edit={edit} container={container} />
        </Section>
      )}
      {jobs.length > 0 && (
        <Section title="Jobs" actions={newIn === "jobs" ? newService : undefined}>
          <JobsTable
            serverId={server.id}
            rows={jobs}
            inProject
            canDeploy={canDeploy}
            edit={(row) => {
              const source = edit && serviceSource(doc, row.ref.service, row.ref.env, "job", false);
              return source && edit ? <JobEditButton serverId={edit.serverId} project={edit.project} baseHash={edit.baseHash} source={source} context={context} /> : null;
            }}
          />
          {jobPipelines.length > 0 && (
            <div className="mt-3">
              <ServicePipelines pipelines={jobPipelines} hrefOf={hrefOf} editHref={editHref} edit={edit} container={container} />
            </div>
          )}
        </Section>
      )}
      {databases.length > 0 && (
        <Section title="Databases" actions={newIn === "databases" ? newService : undefined}>
          <DatabasesTable
            serverId={server.id}
            rows={databases}
            inProject
            canDeploy={canDeploy}
            tests={false}
            edit={(row) => {
              const source = edit && serviceSource(doc, row.ref.service, row.ref.env, "database", false);
              return source && edit ? <BackupsEditButton serverId={edit.serverId} project={edit.project} baseHash={edit.baseHash} source={source} connections={s3} /> : null;
            }}
          />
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
