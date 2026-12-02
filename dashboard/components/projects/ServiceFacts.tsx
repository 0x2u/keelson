import type { ReactNode } from "react";
import { RelativeTime } from "@/components/relative-time";
import type { ServiceView } from "@/contract/types";
import { shortRef } from "@/lib/format";
import type { healthProbe } from "@/lib/service-view-core";

/** One fact: its name at the left, its value at the right, a hairline between facts. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm break-words">{children}</dd>
    </div>
  );
}

const MUTED = "text-muted-foreground";

/** What serves: the version and the one before it, where it answers, how it is judged healthy when a probe says, and what its kind adds (a job's schedule, a database's address). Its state is in the page's header, not here. */
export function ServiceFacts({ service, probe }: { service: ServiceView; probe: ReturnType<typeof healthProbe> }) {
  return (
    <dl className="divide-y border-y">
      {(service.version || service.kind === "container") && (
        <Fact label="Version">
          {service.version ? <span className="font-mono text-xs">{shortRef(service.version)}</span> : <span className={MUTED}>Nothing deployed</span>}
          {service.version && service.updated_at && (
            <span className={MUTED}>
              {" · changed "}
              <RelativeTime at={service.updated_at} />
            </span>
          )}
        </Fact>
      )}
      {service.previous_version && (
        <Fact label="Previous">
          <span className="font-mono text-xs">{shortRef(service.previous_version)}</span>
        </Fact>
      )}
      {service.hosts.length > 0 && (
        <Fact label="Hosts">
          {service.hosts.map((h, i) => (
            <span key={h}>
              {i > 0 && ", "}
              <a href={`https://${h}`} className="rounded-sm font-mono text-xs text-brand-text underline-offset-4 hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none" rel="noreferrer noopener" target="_blank">
                {h}
              </a>
            </span>
          ))}
        </Fact>
      )}
      {probe && (
        <Fact label="Health">
          <span className="font-mono text-xs">{probe.name}</span>
          {probe.planned && <span className={MUTED}> · planned</span>}
          {probe.summary && <p className="text-xs text-muted-foreground">{probe.summary}</p>}
        </Fact>
      )}
      {service.gate === "manual" && <Fact label="Gate">A deployment waits for an approval</Fact>}
      {service.build_on && <Fact label="Built on">{service.build_on}</Fact>}
      {service.job && (
        <>
          <Fact label="Schedule">{service.job.schedule ? <span className="font-mono text-xs">{service.job.schedule}</span> : "On demand only"}</Fact>
          <Fact label="Next run">{service.job.paused ? "Paused" : service.job.next_run ? <RelativeTime at={service.job.next_run} future /> : "None scheduled"}</Fact>
          <Fact label="Last run">{service.job.last_run ? <>{service.job.last_run.status} <RelativeTime at={service.job.last_run.started_at} /></> : "Never ran"}</Fact>
          <Fact label="Does">{service.job.action}</Fact>
        </>
      )}
      {service.database && (
        <>
          <Fact label="Engine">{service.database.engine}{service.database.managed ? " (managed)" : ""}</Fact>
          <Fact label="Address">{service.database.host ? <span className="font-mono text-xs">{service.database.host}{service.database.port ? `:${service.database.port}` : ""}</span> : "Internal"}</Fact>
          <Fact label="Backups">{service.database.backups ? "Configured" : <span className={MUTED}>None configured</span>}</Fact>
        </>
      )}
    </dl>
  );
}
