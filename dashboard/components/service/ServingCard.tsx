import { ArrowUpRightIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { BackupBadge, JobBadge } from "@/components/kit/status";
import { ImageRef, VersionChip, VersionTag } from "@/components/kit/version";
import { StatusDot } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Fact, Facts } from "@/components/ui/data";
import { RelativeTime } from "@/components/ui/time";
import type { ServiceView } from "@/contract/types";
import { describeSchedule } from "@/lib/cron-describe";
import { addressOf, backupState, databaseHref, destinationLabel, engineLabel, retentionText } from "@/lib/database-view-core";
import { shortRef } from "@/lib/format";
import { jobActionLabel, jobHref } from "@/lib/job-view-core";
import { serviceStatus } from "@/lib/status-core";

/** The probe a service is judged by (lib/service-view-core `healthProbe`). */
export type Probe = { name: string; summary?: string; planned: boolean } | undefined;

const LINK = "inline-flex items-center gap-1 rounded-sm font-medium text-accent-text underline-offset-4 hover:underline";

/** A version the way its kind spells it: an image reference for what runs from an image, the identifier for the rest. */
function Version({ service, value, serving }: { service: ServiceView; value: string; serving?: boolean }) {
  if (service.kind === "container" || service.kind === "database") return <ImageRef value={value} serving={serving} />;
  return <VersionChip tag={shortRef(value)} serving={serving} />;
}

function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted">{children}</span>;
}

/**
 * What serves: the version and the one before it (where a roll back goes), where it answers, how it is judged healthy, and what
 * its kind adds (a job's schedule and last run, a database's engine and backups). Only the facts that carry information show.
 */
export function ServingCard({ service, probe, serverId }: { service: ServiceView; probe: Probe; serverId: string }) {
  const tone = serviceStatus(service.state).tone;
  const showVersion = service.version !== undefined || service.kind === "container";
  return (
    <div className={service.job || service.database ? "grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]" : "grid"}>
      <Card className="overflow-hidden">
        <div className="relative px-5 pt-5 pb-4">
                    <div className="relative flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              {showVersion && (
                <>
                  <div className="flex items-center gap-2 text-xs font-medium text-faint">
                    <StatusDot tone={tone} live={service.state === "live"} />
                    Version
                  </div>
                  <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                    {service.version ? <Version service={service} value={service.version} serving={service.state === "live"} /> : <Muted>Nothing deployed</Muted>}
                    {service.version && service.updated_at && (
                      <span className="text-xs text-muted">
                        since <RelativeTime at={service.updated_at} />
                      </span>
                    )}
                  </div>
                </>
              )}
              {!showVersion && (
                <div className="flex items-center gap-2 text-sm text-muted">
                  <StatusDot tone={tone} />
                  {service.kind === "job" ? "A job deploys no version of its own: it runs on its schedule." : "Nothing deployed yet."}
                </div>
              )}
            </div>
            {service.previous_version && (
              <div className="min-w-0 text-right">
                <div className="text-xs font-medium text-faint">Previous</div>
                <div className="mt-2">
                  {service.kind === "container" || service.kind === "database" ? <VersionTag image={service.previous_version} /> : <VersionChip tag={shortRef(service.previous_version)} />}
                </div>
              </div>
            )}
          </div>
        </div>
        {(service.hosts.length > 0 || probe || service.gate === "manual" || service.build_on) && (
          <div className="border-t px-5 py-4">
            <Facts columns={3}>
              {service.hosts.length > 0 && (
                <Fact label="Hosts">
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
              {probe && (
                <Fact label="Health" hint={probe.summary}>
                  <Code>{probe.name}</Code>
                  {probe.planned && <Muted> · planned</Muted>}
                </Fact>
              )}
              {service.gate === "manual" && <Fact label="Gate">A deployment waits for an approval</Fact>}
              {service.build_on && <Fact label="Built on">{service.build_on}</Fact>}
            </Facts>
          </div>
        )}
      </Card>
      {service.job && <JobCard service={service} serverId={serverId} />}
      {service.database && <DatabaseCard service={service} serverId={serverId} />}
    </div>
  );
}

function JobCard({ service, serverId }: { service: ServiceView; serverId: string }) {
  const job = service.job;
  if (!job) return null;
  return (
    <Card>
      <CardHeader
        title="Schedule"
        description={job.schedule ? describeSchedule(job.schedule) : "On demand only"}
        actions={
          <Link href={jobHref(serverId, service)} className={`${LINK} text-xs`}>
            Runs <ArrowUpRightIcon className="size-3" aria-hidden />
          </Link>
        }
      />
      <div className="px-5 pb-5">
        <Facts>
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
          <Fact label="Does">{jobActionLabel(job.action)}</Fact>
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
        description={db.managed ? "Managed on the platform's PostgreSQL" : "External: Keelson backs it up, it does not run it"}
        actions={
          <Link href={databaseHref(serverId, service)} className={`${LINK} text-xs`}>
            Backups <ArrowUpRightIcon className="size-3" aria-hidden />
          </Link>
        }
      />
      <div className="px-5 pb-5">
        <Facts>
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
