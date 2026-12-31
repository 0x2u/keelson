import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PipelineJobs, JobHeader } from "@/components/deployments/PipelineJobs";
import { DeploymentActions } from "@/components/deployments/DeploymentActions";
import { ApprovalBlock, DeploymentFacts, DeploymentSummary } from "@/components/deployments/DeploymentFacts";
import { DeploymentLog, LogPanel } from "@/components/deployments/DeploymentLog";
import { DeploymentSteps } from "@/components/deployments/DeploymentSteps";
import { RolloutPanel } from "@/components/deployments/RolloutPanel";
import { Version } from "@/components/deployments/Version";
import { Allowed } from "@/components/kit/access";
import { LastChanges } from "@/components/kit/beside";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { ScopeOwner } from "@/components/shell/scope";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardBody } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { MetaItem, PageHeader, WithAside } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { ANY_PROJECT, agentActorOf, maySee } from "@/lib/accounts-core";
import { commitInfos } from "@/lib/commit-info";
import { commitKey } from "@/lib/github-core";
import { commitOf } from "@/lib/image-ref-core";
import { startedBy } from "@/lib/labels-core";
import { pipelineOf, focusedJob, type Job } from "@/lib/pipeline-core";
import { loadPipeline } from "@/lib/pipeline-data";
import { deploymentActions, deploymentFacts, deploymentLayout, pendingExplanation } from "@/lib/deployment-view-core";
import { rolloutView } from "@/lib/rollout-view-core";
import { messageOf } from "@/lib/handoff-core";
import { serviceCrumbs } from "@/lib/nav-core";
import { loadFleet } from "@/lib/project-data";
import { requireSession } from "@/lib/session";
import { githubRepoOf } from "@/lib/source-archive-core";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return { title: `Deployment ${(await params).id}` };
}

/**
 * One pipeline of a service, from what started it to what serves: its jobs side by side (build, transfer, roll out, each
 * where it ran and how long), then the steps and the log of the job chosen. Reached by the id of any of its deployments or
 * of its handoff.
 */
export default async function DeploymentPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  const { id } = await params;
  const search = await searchParams;
  const hint = first(search.server);
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const fleet = await loadFleet();
  const records = await loadPipeline(id, fleet, hint);
  // An id says nothing of its project: one of a project the account does not have is as unknown as one that does not exist.
  const about = records?.serving?.deployment.project ?? records?.handoff?.project ?? records?.builder?.deployment.project;
  if (!records || about === undefined || !maySee(account, about)) {
    if (fleet.unanswered.length > 0)
      return (
        <Card>
          <CantTell servers={fleet.unanswered} what="This deployment" />
        </Card>
      );
    notFound();
  }
  const pipeline = pipelineOf(records, now);
  const { serving, handoff } = records;
  const job = focusedJob(pipeline.jobs, first(search.job));
  const ref = pipeline.ref;

  // Roll back and promote belong to the service: they are offered on the deployment that is its latest.
  const d = serving?.deployment;
  const snapshot = serving ? fleet.snapshots.find((s) => s.server.id === serving.serverId) : undefined;
  const project = snapshot?.projects.find((p) => p.name === ref.project);
  const service = project?.services.find((s) => s.service === ref.service && s.env === ref.env);
  const targets = (project?.services ?? []).filter((s) => s.service === ref.service && s.env !== ref.env).map((s) => ({ env: s.env, version: s.version }));
  const repo = githubRepoOf((project ?? fleet.snapshots.find((s) => s.server.id === handoff?.servingServerId)?.projects.find((p) => p.name === ref.project))?.source);
  const sha = pipeline.commit?.sha ?? (d && commitOf(d));
  const commit = repo && sha ? (await commitInfos([{ repo, sha }]))[commitKey(repo, sha)] : undefined;
  const facts = d ? deploymentFacts(d, now) : undefined;
  const actions = d ? deploymentActions(d, { canDeploy: records.canDeploy, me: agentActorOf(account), latest: service?.last_deployment?.id === d.id, previousVersion: service?.previous_version, otherEnvironments: targets.map((t) => t.env) }) : [];
  const failedStep = job?.steps.find((s) => s.view.tone === "danger");
  // The containers of the roll out, as the agent recorded them: none for another kind or a deployment made before it did.
  const rollout = job?.key === "rollout" && d ? rolloutView(d) : undefined;
  const servers = [...new Set(pipeline.jobs.map((j) => j.serverId).filter((s): s is string => s !== undefined))];

  const hrefOf = (j: Job): string => {
    const q = new URLSearchParams({ job: j.key });
    if (hint) q.set("server", hint);
    return `/deployments/${encodeURIComponent(id)}?${q}`;
  };

  return (
    <>
      <ScopeOwner project={ref.project} />
      <LiveRefresh servers={servers} slices={["deployments", "services"]} />
      <PageHeader
        crumbs={serviceCrumbs(ref, { label: `Deployment ${pipeline.id}` })}
        title={`${ref.service}@${ref.env}`}
        status={<StatusBadge view={pipeline.view} />}
        description={commit?.message}
        meta={
          <>
            {d && <Version value={d.version} />}
            {pipeline.commit && (
              <MetaItem>
                {pipeline.commit.url ? (
                  <Link href={pipeline.commit.url} className="font-mono text-xs hover:text-fg">
                    {pipeline.commit.short}
                  </Link>
                ) : (
                  <span className="font-mono text-xs">{pipeline.commit.short}</span>
                )}
                {pipeline.commit.branch && <span className="text-muted"> on {pipeline.commit.branch}</span>}
              </MetaItem>
            )}
            <MetaItem>
              {pipeline.trigger}
              {pipeline.actor && !pipeline.actor.startsWith("/") && pipeline.actor !== "github-webhook" && <span className="text-muted"> · {startedBy(undefined, pipeline.actor)}</span>}
            </MetaItem>
            <MetaItem>
              <RelativeTime at={pipeline.createdAt} />
              {pipeline.took && <span className="text-muted tabular"> · {pipeline.took} in all</span>}
            </MetaItem>
            <span className="inline-flex items-center gap-1 font-mono text-xs text-faint">
              {pipeline.id}
              <CopyButton value={pipeline.id} label="Copy the deployment id" />
            </span>
          </>
        }
        actions={
          serving && d && actions.length > 0 && (
            <Allowed role="deploy">
              <DeploymentActions serverId={serving.serverId} deploymentId={d.id} service={ref} version={d.version} previousVersion={service?.previous_version} actions={actions} targets={targets} />
            </Allowed>
          )
        }
      />

      <WithAside aside={<LastChanges title={`Deployments of ${ref.service}`} snapshots={fleet.snapshots} now={now} about={(r) => r.project === ref.project && r.service === ref.service} />}>
        <div className="space-y-6">
          {d && facts ? (
            deploymentLayout(d) === "deciding" ? (
              <ApprovalBlock facts={facts} env={d.env} approve={actions.find((a) => a.id === "approve")} />
            ) : (
              <DeploymentSummary facts={facts} status={d.status} env={d.env} waiting={pendingExplanation(d)} failedStep={failedStep?.label} traffic={d.rollout?.traffic} />
            )
          ) : (
            handoff && (
              <Callout tone={pipeline.view.tone === "danger" ? "danger" : "info"} role="status">
                {messageOf(handoff)}
              </Callout>
            )
          )}

          <PipelineJobs jobs={pipeline.jobs} current={job?.key} hrefOf={hrefOf} />

          {rollout && <RolloutPanel view={rollout} />}

          {job && (
            <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
              <Card className="h-fit">
                <CardBody className="space-y-4 pt-5">
                  <JobHeader job={job} />
                  {job.steps.length > 0 && <DeploymentSteps rows={job.steps} />}
                  {job.key === "rollout" && facts && (
                    <details className="group border-t pt-3">
                      <summary className="cursor-pointer text-[13px] font-medium text-muted select-none hover:text-fg">Details</summary>
                      <div className="mt-2">
                        <DeploymentFacts facts={facts} />
                      </div>
                    </details>
                  )}
                </CardBody>
              </Card>
              {job.log?.kind === "deployment" ? (
                <DeploymentLog key={`${job.log.deploymentId}-${job.key}`} serverId={job.log.serverId} id={job.log.deploymentId} live={job.log.live} failedStep={failedStep?.name} steps={job.log.steps} />
              ) : job.log ? (
                <LogPanel sections={job.log.sections} fileName={`handoff-${handoff?.id ?? pipeline.id}.log`} live={job.log.live} empty={job.log.empty} allOpen />
              ) : (
                <Card>
                  <CardBody className="pt-5 text-[13px] text-muted">This job has not started: its steps and its log appear here when it does.</CardBody>
                </Card>
              )}
            </div>
          )}
        </div>
      </WithAside>
    </>
  );
}
