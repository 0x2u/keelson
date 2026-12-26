import { ArrowUpRightIcon } from "lucide-react";
import Link from "next/link";
import { gateWords } from "@/lib/approval-core";
import type { ReactNode } from "react";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { BackupBadge, JobBadge } from "@/components/kit/status";
import { VersionTag } from "@/components/kit/version";
import { Card, CardHeader } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Fact, Facts } from "@/components/ui/data";
import { RelativeTime } from "@/components/ui/time";
import type { ServiceView } from "@/contract/types";
import { describeSchedule } from "@/lib/cron-describe";
import { addressOf, backupState, databaseHref, destinationLabel, engineLabel, retentionText } from "@/lib/database-view-core";
import { isBuiltJob, jobActionLabel, jobHref, jobState, runNowBlocked } from "@/lib/job-view-core";

/** The probe a service is judged by (lib/service-view-core `healthProbe`). */
export type Probe = { name: string; summary?: string; planned: boolean } | undefined;

const LINK = "inline-flex items-center gap-1 rounded-sm font-medium text-accent-text underline-offset-4 hover:underline";

function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted">{children}</span>;
}

/**
 * What serves, in one row of facts: where it answers, since when, how it is judged healthy, the version a roll back returns to
 * (the one that serves is in the page's header). A job has its schedule and last run instead, a database its engine and
 * backups. Only the facts that carry information show. `usage` is what its container takes now.
 */
export function ServingCard({ service, probe, serverId, canDeploy, usage }: { service: ServiceView; probe: Probe; serverId: string; canDeploy: boolean; usage?: ReactNode }) {
  // A job and a database say when they last ran or were backed up in their own card.
  const since = (service.job && !isBuiltJob(service)) || service.database ? undefined : service.updated_at;
  const undeployed = (!service.job || isBuiltJob(service)) && !service.database && service.version === undefined;
  const facts = service.hosts.length > 0 || since || undeployed || probe || service.previous_version || service.gate === "manual" || service.build_on;
  return (
    <div className="grid gap-4">
      {facts && (
        <Card className="px-4 py-4">
          <Facts columns={4}>
            {service.hosts.length > 0 && (
              <Fact label="Address">
                <ul className="grid gap-1">
                  {service.hosts.map((h) => (
                    <li key={h} className="min-w-0">
                      <a href={`https://${h}`} target="_blank" rel="noreferrer noopener" className={`${LINK} font-mono text-xs break-all`}>
                        {h}
                        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
                      </a>
                    </li>
                  ))}
                </ul>
              </Fact>
            )}
            {undeployed && (
              <Fact label="Serving">
                <Muted>Nothing deployed yet</Muted>
              </Fact>
            )}
            {since && !undeployed && (
              <Fact label="Deployed">
                <RelativeTime at={since} />
              </Fact>
            )}
            {usage && <Fact label="Using now">{usage}</Fact>}
            {probe && (
              <Fact label="Health" hint={probe.summary}>
                <Code>{probe.name}</Code>
                {probe.planned && <Muted> · planned</Muted>}
              </Fact>
            )}
            {service.previous_version && (
              <Fact label="Rolls back to">
                <VersionTag image={service.previous_version} />
              </Fact>
            )}
            {service.gate === "manual" && <Fact label="Gate">A deployment waits for {gateWords(service)}</Fact>}
            {service.build_on && <Fact label="Built on">{service.build_on}</Fact>}
          </Facts>
        </Card>
      )}
      {service.job && <JobCard service={service} serverId={serverId} canDeploy={canDeploy} />}
      {service.database && <DatabaseCard service={service} serverId={serverId} />}
    </div>
  );
}

function JobCard({ service, serverId, canDeploy }: { service: ServiceView; serverId: string; canDeploy: boolean }) {
  const job = service.job;
  if (!job) return null;
  return (
    <Card>
      <CardHeader
        title="Schedule"
        description={job.schedule ? describeSchedule(job.schedule) : "On demand only"}
        actions={
          <div className="flex items-center gap-3">
            <Link href={jobHref(serverId, service)} className={`${LINK} text-xs`}>
              Runs <ArrowUpRightIcon className="size-3" aria-hidden />
            </Link>
            <RunJobButton serverId={serverId} service={{ project: service.project, service: service.service, env: service.env }} blocked={runNowBlocked({ state: jobState(service), service })} canDeploy={canDeploy} />
          </div>
        }
      />
      <div className="px-4 pb-5">
        <Facts columns={4}>
          {job.schedule && (
            <Fact label="Cron">
              <Code>{job.schedule}</Code>
              {job.timezone && <Muted> · {job.timezone}</Muted>}
            </Fact>
          )}
          <Fact label="Next run">{job.paused ? "Paused" : job.next_run ? <RelativeTime at={job.next_run} future /> : <Muted>None scheduled</Muted>}</Fact>
          <Fact label="Last run" hint={job.last_run?.detail}>
            {job.last_run ? (
              <span className="inline-flex flex-wrap items-center gap-2">
                <JobBadge status={job.last_run.status} plain />
                <RelativeTime at={job.last_run.started_at} className="text-muted" />
              </span>
            ) : (
              <Muted>Never ran</Muted>
            )}
          </Fact>
          <Fact label="Does">{jobActionLabel(job.action, isBuiltJob(service))}</Fact>
        </Facts>
      </div>
    </Card>
  );
}

function DatabaseCard({ service, serverId }: { service: ServiceView; serverId: string }) {
  const db = service.database;
  if (!db) return null;
  const address = addressOf(db);
  const backups = db.backups;
  return (
    <Card>
      <CardHeader
        title={engineLabel(db)}
        description={db.managed ? `Managed on the platform's ${engineLabel({ engine: db.engine })}` : "External: Keelson backs it up, it does not run it"}
        actions={
          <Link href={databaseHref(serverId, service)} className={`${LINK} text-xs`}>
            Backups <ArrowUpRightIcon className="size-3" aria-hidden />
          </Link>
        }
      />
      <div className="px-4 pb-5">
        <Facts columns={4}>
          <Fact label="Address">{address ? <Code className="break-all">{address}</Code> : "Internal"}</Fact>
          <Fact label="Backups" hint={backups ? retentionText(backups) : undefined}>
            <span className="inline-flex flex-wrap items-center gap-2">
              <BackupBadge state={backupState(backups)} plain />
              {backups?.last_run && <RelativeTime at={backups.last_run.started_at} className="text-muted" />}
            </span>
          </Fact>
          {backups && backups.destinations.length > 0 && (
            <Fact label="Sent to">
              <ul className="grid gap-0.5">
                {backups.destinations.map((d) => (
                  <li key={d}>{destinationLabel(d)}</li>
                ))}
              </ul>
            </Fact>
          )}
          {backups?.next_run && !backups.paused && (
            <Fact label="Next backup">
              <RelativeTime at={backups.next_run} future />
            </Fact>
          )}
        </Facts>
      </div>
    </Card>
  );
}
