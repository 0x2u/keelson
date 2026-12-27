import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CloneDialog } from "@/components/databases/CloneDialog";
import { DatabaseData, DatabaseDataSkeleton } from "@/components/databases/DatabaseData";
import { BackupActions, BackupList, BackupSettings, LiveFacts, LiveFactsSkeleton, LiveSize, Proofs, RunsSection } from "@/components/databases/DatabaseSections";
import { LatestRuns } from "@/components/databases/LatestRuns";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { RotatePasswordDialog } from "@/components/databases/RotatePasswordDialog";
import { RestoreTestStatus, RestoreTestStatusSkeleton } from "@/components/databases/RestoreTestStatus";
import { RunJobButton } from "@/components/jobs/RunJobButton";
import { lastRunText, nextRunText } from "@/components/jobs/run-text";
import { LiveRefresh } from "@/components/kit/live";
import { BackupBadge } from "@/components/kit/status";
import { CantTell } from "@/components/kit/unanswered";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardList, CardRow } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/code";
import { Fact, Facts, Stat, STAT_GROUP } from "@/components/ui/data";
import { Callout, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { MetaItem, PageBody, PageHeader, Section } from "@/components/ui/page";
import { ANY_PROJECT, mayRole, maySee } from "@/lib/accounts-core";
import { parseRef, refKey } from "@/lib/agent-core";
import { loadServer } from "@/lib/data";
import { stopText } from "@/lib/database-restore-core";
import { addressOf, cloneSources, databasesHref, engineLabel, findDatabase, hostingLabel, isFileEngine, needsPassword } from "@/lib/database-view-core";
import { entityMetadata, routeName } from "@/lib/metadata";
import { serverCrumbs, serviceHref } from "@/lib/nav-core";
import { loadCapabilities } from "@/lib/project-data";
import { anyRunning, highlightedRun, latestRun, splitRuns } from "@/lib/run-core";
import { serverSnapshot } from "@/lib/server-data";
import { databaseExplore, databaseLive, serviceRuns } from "@/lib/service-data";
import { requireSession } from "@/lib/session";
import { canBackUpVolumes } from "@/lib/volume-backup-core";

const RUNS_SHOWN = 30;

export async function generateMetadata({ params }: { params: Promise<{ id: string; name: string }> }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Database");
}

/** One database: what its file and the agent say of it, its backups, its proofs, and what can be done to it. `name` is the service's reference, "project/service@env". */
export default async function DatabasePage({ params, searchParams }: { params: Promise<{ id: string; name: string }>; searchParams: Promise<{ run?: string | string[] }> }) {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  const [{ id, name: raw }, { run }] = await Promise.all([params, searchParams]);
  const ref = parseRef(routeName(raw));
  if (!ref || !maySee(account, ref.project)) notFound();
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const crumbs = serverCrumbs(server, { label: "Databases", href: databasesHref(id) }, { label: refKey(ref) });
  if (snapshot.reach !== "up") {
    return (
      <>
        <PageHeader crumbs={crumbs} title={refKey(ref)} />
        <Card>
          <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="This database" />
        </Card>
      </>
    );
  }
  const row = findDatabase(snapshot.projects, ref);
  if (!row) notFound();
  const db = row.database;
  const canDeploy = snapshot.server.canDeploy;
  const address = addressOf(db);
  const files = isFileEngine(db.engine);
  const stops = db.services ?? [];
  // An agent from before volume backups restores a SQLite file by hand only.
  const restorable = db.engine !== "sqlite" || canBackUpVolumes(await loadCapabilities(id));

  // Each of these can be slow or fail on its own (the database server, the backup destination): they stream in separately and
  // show their own error. The runs are read first: they decide whether the page keeps refreshing.
  const runs = await serviceRuns(id, ref, RUNS_SHOWN);
  const split = splitRuns(runs.data ?? []);
  const running = row.state === "running" || anyRunning(runs.data);
  const live = databaseLive(id, ref);
  const highlight = highlightedRun(run);
  const lastBackup = db.backups?.last_run ?? latestRun(split.backups);

  return (
    <>
      <LiveRefresh servers={[id]} slices={["status", "projects", "services"]} />
      <RefreshWhile active={running} />
      <PageHeader
        crumbs={crumbs}
        title={refKey(ref)}
        status={
          <>
            <BackupBadge state={row.state} />
            {split.restores[0]?.status === "running" && <StatusBadge view={{ tone: "info", label: "Restoring", live: true }} />}
          </>
        }
        meta={
          <>
            <MetaItem>
              <Badge tone="accent">{engineLabel(db)}</Badge>
            </MetaItem>
            <MetaItem>{hostingLabel(db)}</MetaItem>
            <MetaItem className="font-mono text-xs">
              {address || "No address"}
            </MetaItem>
          </>
        }
        actions={
          <>
            <Button variant="ghost" asChild>
              <Link href={serviceHref(ref)}>
                <ICONS.service /> Open the service
              </Link>
            </Button>
            <Suspense fallback={null}>
              <BackupActions serverId={id} row={row} canDeploy={canDeploy} only="restore" restorable={restorable} />
            </Suspense>
            {db.backups && (
              <RunJobButton
                serverId={id}
                service={ref}
                kind="backup"
                blocked={split.backups[0]?.status === "running" ? "A backup is already running." : null}
                canDeploy={canDeploy}
                variant="primary"
                size="md"
              />
            )}
          </>
        }
      />

      <PageBody>
        {needsPassword(db) && !db.has_password && (
          <Callout tone="warning" title="The agent holds no password for this database">
            Backups, restores and the live probe need it. A managed database gets one when it is first deployed; for one declared from outside, set it in the project&apos;s secrets.
          </Callout>
        )}

        <div className={STAT_GROUP}>
          <Stat
            label="Size"
            value={
              <Suspense fallback={<Skeleton className="mt-1 h-6 w-20" />}>
                <LiveSize live={live} />
              </Suspense>
            }
            hint="Measured now"
          />
          <Stat label="Last backup" value={<span className="text-base font-medium tracking-normal">{db.backups ? lastRunText(lastBackup, "text-xs text-muted") : "–"}</span>} hint={db.backups ? undefined : "No backup configured"} />
          <Stat
            label="Next backup"
            value={
              <span className="text-base font-medium tracking-normal">
                {nextRunText(db.backups ? { running: db.backups.last_run?.status === "running", paused: db.backups.paused, next_run: db.backups.next_run } : null)}
              </span>
            }
          />
          <Stat
            label="Restore test"
            value={
              <span className="text-base font-medium tracking-normal">
                <Suspense fallback={<RestoreTestStatusSkeleton />}>
                  <RestoreTestStatus serverId={id} service={ref} />
                </Suspense>
              </span>
            }
          />
        </div>

        <LatestRuns backup={latestRun(split.backups)} restore={latestRun(split.restores)} />

        <div className="grid gap-x-6 gap-y-10 lg:grid-cols-2">
          <Section title="Database" description="What its file and the agent say of it.">
            <Card>
              <CardBody className="pt-5">
                <Facts columns={2}>
                  <Fact label="Engine">{engineLabel(db)}</Fact>
                  <Fact label="Managed">{db.managed ? `Yes: on the platform's ${engineLabel({ engine: db.engine })}` : db.engine === "sqlite" ? "No: a file on the server" : db.engine === "volume" ? "No: a volume on the server" : "No: declared from outside"}</Fact>
                  <Fact label="Address" className="sm:col-span-2">
                    {address ? (
                      <span className="flex min-w-0 items-center gap-1">
                        <span className="font-mono text-xs [overflow-wrap:anywhere]">{address}</span>
                        <CopyButton value={address} label="Copy address" />
                      </span>
                    ) : (
                      "–"
                    )}
                  </Fact>
                  {needsPassword(db) && <Fact label="Password">{db.has_password ? "Held by the agent" : "None held"}</Fact>}
                  <Suspense fallback={<LiveFactsSkeleton />}>
                    <LiveFacts live={live} engine={db.engine} />
                  </Suspense>
                </Facts>
              </CardBody>
            </Card>
          </Section>
          <Section title="Backup" description="How its file has it backed up.">
            <BackupSettings backups={db.backups} serverId={id} />
          </Section>
        </div>

        {db.engine !== "volume" && mayRole(account, "admin") && (
          <Section id="data" title="Data" description="Its tables and their rows, read in a read-only session. Columns that look like secrets stay hidden until you reveal them.">
            <Suspense fallback={<DatabaseDataSkeleton />}>
              <DatabaseData serverId={id} dbRef={ref} overview={databaseExplore(id, ref)} canDeploy={canDeploy} />
            </Suspense>
          </Section>
        )}

        {db.backups && (
          <Section
            id="backups"
            title="Backups"
            description={`What is at the destinations, newest first. ${!files ? "Restore one into a new database, or over this one." : restorable ? "Restore one over the live files." : "This server's agent restores them by hand only: update it to restore from here."}`}
          >
            <Suspense fallback={<Skeleton className="h-40 rounded-xl" />}>
              <BackupList serverId={id} row={row} canDeploy={canDeploy} restorable={restorable} />
            </Suspense>
          </Section>
        )}

        <Section
          title="Proofs"
          description="A backup you never restored is a hope. The last time each was shown to work, and the restore tests."
          actions={
            <Suspense fallback={null}>
              <BackupActions serverId={id} row={row} canDeploy={canDeploy} only="proofs" />
            </Suspense>
          }
        >
          <Suspense fallback={<Skeleton className="h-32 rounded-xl" />}>
            <Proofs serverId={id} row={row} />
          </Suspense>
        </Section>

        <RunsSection
          title="Backup runs"
          description={`The ${RUNS_SHOWN} most recent runs of the database, newest first.`}
          error={runs.error}
          list={split.backups}
          empty="No backup has run yet."
          highlight={highlight}
        />
        <RunsSection
          title="Restores and clones"
          description={`Recent ones, newest first.${files ? "" : " A finished restore ends with the row counts of each table, to compare with the source."}`}
          error={runs.error}
          list={split.restores}
          empty="No restore or clone yet."
          openFirst
          highlight={highlight}
        />

        {mayRole(account, "admin") && (
          <Section title="Danger zone" description="These replace or change what services connected to this database rely on. Each asks for its name, and an unlocked session.">
            <Card className="shadow-[0_0_0_1px_color-mix(in_oklab,var(--danger)_30%,transparent)]">
              <CardList className="border-t-0">
                <CardRow className="flex-wrap justify-between gap-y-2 py-4">
                  <div className="min-w-0 max-w-xl">
                    <p className="text-[13px] font-medium text-fg">Clone from another database</p>
                    <p className="mt-0.5 text-[13px] text-muted">
                      Replaces the data of {refKey(ref)} with a copy of another database of the same engine on this server, taken now.{files && ` ${stopText(stops)}`}
                    </p>
                  </div>
                  <CloneDialog serverId={id} service={ref} engine={db.engine} stops={stops} sources={cloneSources(snapshot.projects, ref)} canDeploy={canDeploy} />
                </CardRow>
                {db.managed && db.has_password && (
                  <CardRow className="flex-wrap justify-between gap-y-2 py-4">
                    <div className="min-w-0 max-w-xl">
                      <p className="text-[13px] font-medium text-fg">Rotate password</p>
                      <p className="mt-0.5 text-[13px] text-muted">Sets a new password on the database. The services that use it keep the old one until they are redeployed.</p>
                    </div>
                    <RotatePasswordDialog serverId={id} service={ref} canDeploy={canDeploy} />
                  </CardRow>
                )}
              </CardList>
            </Card>
          </Section>
        )}
      </PageBody>
    </>
  );
}
