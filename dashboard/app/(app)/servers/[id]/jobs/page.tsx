import type { Metadata } from "next";
import { JobsTable } from "@/components/jobs/JobsTable";
import { LiveRefresh } from "@/components/kit/live";
import { CantTell } from "@/components/kit/unanswered";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { Card } from "@/components/ui/card";
import { Stat, STAT_GROUP } from "@/components/ui/data";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { refKey } from "@/lib/agent-core";
import { loadServer } from "@/lib/data";
import { jobRows } from "@/lib/job-view-core";
import { entityTitle } from "@/lib/metadata";
import { serverSnapshot } from "@/lib/server-data";
import { requireSession } from "@/lib/session";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return { title: entityTitle("Jobs", loadServer(id).name) };
}

/** The scheduled jobs of one server (the services of kind job of its projects), the ones that need a look first. */
export default async function ServerJobsPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const rows = jobRows(snapshot.projects);
  const look = rows.filter((r) => r.state === "failed" || r.state === "missed").length;
  const running = rows.filter((r) => r.state === "running").length;
  const next = rows
    .filter((r) => !r.paused && r.state !== "disabled" && r.nextRun)
    .sort((a, b) => Date.parse(a.nextRun as string) - Date.parse(b.nextRun as string))[0];

  return (
    <>
      <LiveRefresh servers={[id]} slices={["status", "projects", "services"]} />
      <ServerHeader serverId={id} />
      <PageBody>
        {snapshot.reach !== "up" ? (
          <Card>
            <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="Its jobs" />
          </Card>
        ) : rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<ICONS.job />}
              title="No jobs on this server"
              description="A service of kind job in a project's file runs a command, an HTTP request or a backup on a schedule, and shows up here with its runs."
            />
          </Card>
        ) : (
          <>
            <div className={STAT_GROUP}>
              <Stat label="Jobs" value={rows.length} hint={`${rows.filter((r) => r.schedule).length} on a schedule`} />
              <Stat label="Need a look" value={look} tone={look > 0 ? "danger" : "success"} hint={look > 0 ? "Last run failed or was missed" : "Every last run went well"} />
              <Stat label="Running now" value={running} tone={running > 0 ? "info" : undefined} hint={running > 0 ? "This page follows them" : "Nothing is running"} />
              <Stat
                label="Next run"
                value={next?.nextRun ? <RelativeTime at={next.nextRun} future /> : "–"}
                hint={next ? <span className="font-mono [overflow-wrap:anywhere]">{refKey(next.ref)}</span> : "Nothing scheduled"}
              />
            </div>
            <Section title="Jobs" description="Those that need a look first. Open one for its schedule and the output of its runs.">
              <JobsTable serverId={id} rows={rows} canDeploy={snapshot.server.canDeploy} />
            </Section>
          </>
        )}
      </PageBody>
    </>
  );
}
