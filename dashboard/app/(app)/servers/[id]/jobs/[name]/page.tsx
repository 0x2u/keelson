import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { JobRunList } from "@/components/jobs/JobRunList";
import { historyLabel, RunHistory } from "@/components/jobs/RecentRuns";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { lastRunText, nextRunText } from "@/components/jobs/run-text";
import { LiveRefresh } from "@/components/kit/live";
import { VersionTag } from "@/components/kit/version";
import { CantTell } from "@/components/kit/unanswered";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Fact, Facts, Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section } from "@/components/ui/page";
import { ANY_PROJECT, maySee } from "@/lib/accounts-core";
import { refKey } from "@/lib/agent-core";
import { parseRef } from "@/lib/api-v1-core";
import { describeSchedule } from "@/lib/cron-describe";
import { loadServer } from "@/lib/data";
import { findJob, JOB_STATES, jobActionLabel, jobsHref, noRunsText, runNowBlocked } from "@/lib/job-view-core";
import { entityMetadata, routeName } from "@/lib/metadata";
import { serverCrumbs, serviceHref } from "@/lib/nav-core";
import { anyRunning, highlightedRun } from "@/lib/run-core";
import { serverSnapshot } from "@/lib/server-data";
import { serviceRuns } from "@/lib/service-data";
import { requireSession } from "@/lib/session";

const RUNS_SHOWN = 50;

export async function generateMetadata({ params }: { params: Promise<{ id: string; name: string }> }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Job");
}

/** One job: what its file says of it, and its runs with their output. `name` is the service's reference, "project/service@env". */
export default async function JobPage({ params, searchParams }: { params: Promise<{ id: string; name: string }>; searchParams: Promise<{ run?: string | string[] }> }) {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  const [{ id, name: raw }, { run }] = await Promise.all([params, searchParams]);
  const ref = parseRef(routeName(raw));
  if (!ref || !maySee(account, ref.project)) notFound();
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const crumbs = serverCrumbs(server, { label: "Jobs", href: jobsHref(id) }, { label: refKey(ref) });
  if (snapshot.reach !== "up") {
    return (
      <>
        <PageHeader crumbs={crumbs} title={refKey(ref)} />
        <Card>
          <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="This job" />
        </Card>
      </>
    );
  }
  const job = findJob(snapshot.projects, ref);
  if (!job) notFound();

  const runs = await serviceRuns(id, ref, RUNS_SHOWN);
  const blocked = runNowBlocked(job);
  const canDeploy = snapshot.server.canDeploy;
  const list = runs.data ?? [];
  const finished = list.filter((r) => r.status === "succeeded" || r.status === "failed");
  const succeeded = finished.filter((r) => r.status === "succeeded").length;
  const words = job.schedule ? describeSchedule(job.schedule) : "On demand";

  return (
    <>
      <LiveRefresh servers={[id]} slices={["status", "projects", "services"]} />
      <RefreshWhile active={job.state === "running" || anyRunning(runs.data)} />
      <PageHeader
        crumbs={crumbs}
        title={refKey(ref)}
        status={<StatusBadge view={JOB_STATES[job.state]} />}
        meta={
          <>
            <MetaItem>{jobActionLabel(job.action, job.built)}</MetaItem>
            <MetaItem>{words}</MetaItem>
            <MetaItem>{server.name}</MetaItem>
          </>
        }
        actions={
          <>
            <Button variant="ghost" asChild>
              <Link href={serviceHref(ref)}>
                <ICONS.service /> Open the service
              </Link>
            </Button>
            {job.built && canDeploy && (
              <Button variant={job.state === "unbuilt" ? "primary" : "secondary"} asChild>
                <Link href={`${serviceHref(ref)}&deploy=1`}>
                  <ICONS.deploy /> Deploy
                </Link>
              </Button>
            )}
            <RunJobButton serverId={id} service={ref} blocked={blocked} canDeploy={canDeploy} variant={job.state === "unbuilt" ? "secondary" : "primary"} size="md" />
          </>
        }
      />

      <PageBody>
        {job.state === "disabled" && (
          <Callout tone="muted" title="This job does not run">
            {blocked} Its project&apos;s file decides: edit it, or switch the job on, to run it again.
          </Callout>
        )}

        {job.state === "unbuilt" && (
          <Callout tone="info" title="Its code is not built yet">
            Deploy it once: every run then starts the latest build{job.schedule ? ", and its schedule begins" : ""}.
          </Callout>
        )}

        <div className={STAT_GROUP}>
          <Stat label="Last run" value={<span className="text-base font-medium tracking-normal">{lastRunText(job.lastRun, "text-xs text-muted")}</span>} />
          <Stat
            label="Next run"
            value={<span className="text-base font-medium tracking-normal">{nextRunText({ running: job.state === "running", paused: job.paused, next_run: job.nextRun })}</span>}
            hint={job.timezone ? `Time zone ${job.timezone}` : undefined}
          />
          <Stat
            label="Success rate"
            value={finished.length > 0 ? Math.round((succeeded / finished.length) * 100) : "–"}
            unit={finished.length > 0 ? "%" : undefined}
            tone={finished.length === 0 ? undefined : succeeded === finished.length ? "success" : succeeded / finished.length >= 0.8 ? "warning" : "danger"}
            hint={finished.length > 0 ? `${succeeded} of the last ${finished.length} finished runs` : "No finished run yet"}
          />
          <Stat
            label="Recent runs"
            value={list.length}
            hint={list.length > 0 ? historyLabel(list.slice(0, 20)) : "None recorded"}
            chart={
              list.length > 0 ? (
                <div className="px-4 pb-4">
                  <RunHistory runs={list.slice(0, 30)} />
                </div>
              ) : undefined
            }
          />
        </div>

        <Section title="Job" description="What its project's file says of it.">
          <Card>
            <CardBody className="pt-5">
              <Facts columns={4}>
                <Fact label="Schedule" hint={job.schedule ? words : undefined}>
                  {job.schedule ? <Code>{job.schedule}</Code> : "None: it runs only when you start it"}
                </Fact>
                <Fact label="Time zone">{job.timezone ?? "–"}</Fact>
                <Fact label="Action">{jobActionLabel(job.action, job.built)}</Fact>
                <Fact label="Next run">{job.paused ? "Paused" : job.nextRun ? nextRunText({ next_run: job.nextRun }) : "Nothing scheduled"}</Fact>
                {job.service.version !== undefined && job.built && (
                  <Fact label="Version">
                    <VersionTag image={job.service.version} />
                  </Fact>
                )}
              </Facts>
            </CardBody>
          </Card>
        </Section>

        <Section title="Runs" description={`The ${RUNS_SHOWN} most recent runs, newest first. Open one for its output.`}>
          {runs.error !== undefined ? (
            <Callout tone="danger" title="Could not load the runs">
              {runs.error}
            </Callout>
          ) : list.length === 0 ? (
            <Card>
              <EmptyState
                icon={<ICONS.history />}
                title="No run yet"
                description={`${noRunsText(job)}${canDeploy && blocked === null ? " Use Run now to start one immediately." : ""}`}
              />
            </Card>
          ) : (
            <Card className="overflow-hidden">
              <JobRunList runs={list} highlight={highlightedRun(run)} />
            </Card>
          )}
        </Section>
      </PageBody>
    </>
  );
}
