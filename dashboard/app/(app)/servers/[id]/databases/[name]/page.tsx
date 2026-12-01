import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CloneDialog } from "@/components/databases/CloneDialog";
import { LatestRuns } from "@/components/databases/LatestRuns";
import { ProveKeyDialog } from "@/components/databases/ProveKeyDialog";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { RestoreDialog } from "@/components/databases/RestoreDialog";
import { RotatePasswordDialog } from "@/components/databases/RotatePasswordDialog";
import { TestRestoreDialog } from "@/components/databases/TestRestoreDialog";
import { CantTell } from "@/components/fleet/Unreachable";
import { CopyButton } from "@/components/copy-button";
import { InlineLink } from "@/components/layout";
import { Fact, Facts, Ledger, LedgerRow, Section } from "@/components/servers/ledger";
import { JobRunList } from "@/components/JobRunList";
import { PageHeader } from "@/components/page-header";
import { RelativeTime } from "@/components/relative-time";
import { RunJobButton } from "@/components/RunJobButton";
import { Notice } from "@/components/states";
import { BackupBadge, StatusBadge } from "@/components/status";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { parseRef } from "@/lib/api-v1-core";
import { refKey } from "@/lib/agent-core";
import { loadServer, type Loaded } from "@/lib/data";
import type { Backup, BackupInfo, JobRun, Live, Proof, Ref, RestoreTest } from "@/contract/types";
import {
  addressOf,
  cloneSources,
  databasesHref,
  destinationLabel,
  engineLabel,
  findDatabase,
  proofLabel,
  proofsOf,
  retentionText,
  type DatabaseRow,
} from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";
import { entityMetadata, routeName } from "@/lib/metadata";
import { serverCrumbs, serviceHref } from "@/lib/nav-core";
import { testProgress } from "@/lib/readiness-run-core";
import { anyRunning, highlightedRun, latestRun, splitRuns } from "@/lib/run-core";
import { serverProofs, serverSnapshot } from "@/lib/server-data";
import { databaseBackups, databaseLive, restoreTests, serviceRuns } from "@/lib/service-data";

const RUNS_SHOWN = 30;

export async function generateMetadata({ params }: { params: Promise<{ id: string; name: string }> }): Promise<Metadata> {
  const { id, name } = await params;
  return entityMetadata(routeName(name), loadServer(id).name, "Database");
}

/** One database: what its file and the agent say of it, its backups, its proofs, and what can be done to it. `name` is the service's reference, "project/service@env". */
export default async function DatabasePage({ params, searchParams }: { params: Promise<{ id: string; name: string }>; searchParams: Promise<{ run?: string | string[] }> }) {
  const [{ id, name: raw }, { run }] = await Promise.all([params, searchParams]);
  const ref = parseRef(decodeURIComponent(raw));
  if (!ref) notFound();
  const server = loadServer(id);
  const snapshot = await serverSnapshot(id);
  const crumbs = serverCrumbs(server, { label: "Databases", href: databasesHref(id) }, { label: refKey(ref) });
  if (snapshot.reach !== "up") {
    return (
      <>
        <PageHeader title={refKey(ref)} breadcrumbs={crumbs} />
        <CantTell servers={[{ id, name: server.name, reason: snapshot.error }]} what="This database" />
      </>
    );
  }
  const row = findDatabase(snapshot.projects, ref);
  if (!row) notFound();
  const db = row.database;
  const canDeploy = snapshot.server.canDeploy;

  // Each of these can be slow or fail on its own (the database server, the backup destination): they stream in separately and
  // show their own error. The runs are read first: they decide whether the page keeps refreshing.
  const runs = await serviceRuns(id, ref, RUNS_SHOWN);
  const split = splitRuns(runs.data ?? []);
  const running = row.state === "running" || anyRunning(runs.data);

  return (
    <>
      <RefreshWhile active={running} />
      <PageHeader
        breadcrumbs={crumbs}
        title={refKey(ref)}
        status={
          <>
            <Badge variant="outline">{engineLabel(db)}</Badge>
            <BackupBadge state={row.state} />
            {split.restores[0]?.status === "running" && <StatusBadge view={{ tone: "info", label: "Restoring", live: true }} />}
          </>
        }
        description={<span className="font-mono text-xs">{addressOf(db) || "No address"}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {db.backups && <RunJobButton serverId={id} service={ref} kind="backup" disabled={split.backups[0]?.status === "running"} canDeploy={canDeploy} />}
            <Suspense fallback={null}>
              <Actions serverId={id} row={row} canDeploy={canDeploy} sources={cloneSources(snapshot.projects, ref)} />
            </Suspense>
          </div>
        }
      />

      <div className="space-y-8">
        {!db.has_password && (
          <p className="max-w-prose text-sm text-muted-foreground">
            <span className="font-medium text-foreground">The agent holds no password for this database.</span> Backups, restores and the live probe need it. A managed database gets one when it is first deployed; for one declared from outside, set it in
            the project&apos;s secrets.
          </p>
        )}
        <LatestRuns backup={latestRun(split.backups)} restore={latestRun(split.restores)} />
        <Section title="Database" action={<InlineLink href={serviceHref(ref)}>Open the service</InlineLink>}>
          <Facts>
            <Fact label="Engine">{engineLabel(db)}</Fact>
            <Fact label="Address">
              <span className="font-mono text-xs">{addressOf(db) || "–"}</span>
            </Fact>
            <Fact label="Managed">{db.managed ? "Yes: on the platform's PostgreSQL" : "No: declared from outside"}</Fact>
            <Fact label="Password">{db.has_password ? "Held by the agent" : "None held"}</Fact>
            <Suspense fallback={<LiveSkeleton />}>
              <LiveFacts live={databaseLive(id, ref)} />
            </Suspense>
          </Facts>
        </Section>
        <BackupSettings backups={db.backups} />

        {db.backups && (
          <Section title="Backups">
            <Suspense fallback={<Skeleton className="h-24 w-full rounded-lg" />}>
              <BackupList serverId={id} row={row} canDeploy={canDeploy} />
            </Suspense>
          </Section>
        )}

        <Suspense fallback={<Skeleton className="h-32 w-full rounded-lg" />}>
          <Proofs serverId={id} row={row} />
        </Suspense>

        <RunsSection title="Backup runs" description={`The ${RUNS_SHOWN} most recent runs of the database, newest first. A clone is listed with the backups.`} error={runs.error} list={split.backups} empty="No backup has run yet." highlight={highlightedRun(run)} />
        <RunsSection
          title="Restores"
          description="Recent restores, newest first. A finished restore ends with the row counts of each table, to compare with the source."
          error={runs.error}
          list={split.restores}
          empty="No restore yet."
          openFirst
          highlight={highlightedRun(run)}
        />
      </div>
    </>
  );
}

function BackupSettings({ backups }: { backups: BackupInfo | undefined }) {
  return (
    <Section title="Backup">
      {backups ? (
        <Facts>
          <Fact label="Schedule">
            {backups.schedule ? (
              <>
                <span className="font-mono text-xs">{backups.schedule}</span>
                {backups.timezone && <span className="ml-2 text-xs text-muted-foreground">{backups.timezone}</span>}
              </>
            ) : (
              "None: backups are made on demand"
            )}
          </Fact>
          <Fact label="Next run">{backups.paused ? "Paused" : backups.next_run ? <RelativeTime at={backups.next_run} future /> : "–"}</Fact>
          <Fact label="Destinations">
            {backups.destinations.length === 0 ? (
              "None"
            ) : (
              <ul className="space-y-0.5">
                {backups.destinations.map((d) => (
                  <li key={d} className="break-all" title={d}>
                    {destinationLabel(d)}
                  </li>
                ))}
              </ul>
            )}
          </Fact>
          <Fact label="Retention">{retentionText(backups)}</Fact>
          <Fact label="Encrypted to">
            {backups.recipients} {backups.recipients === 1 ? "key" : "keys"}
          </Fact>
        </Facts>
      ) : (
        <p className="max-w-prose text-sm text-muted-foreground">This database is declared without a backup section, so nothing is scheduled. Add one to its service in the project&apos;s file.</p>
      )}
    </Section>
  );
}

function LiveSkeleton() {
  return (
    <div className="px-4 py-3" role="status" aria-busy="true" aria-label="Loading the database server">
      <Skeleton className="h-4 w-48" />
    </div>
  );
}

async function LiveFacts({ live }: { live: Promise<Loaded<Live>> }) {
  const result = await live;
  if (result.error !== undefined) return <Fact label="Live">The database cannot be reached: {result.error}</Fact>;
  return (
    <>
      <Fact label="Server version">
        <span className="tabular">PostgreSQL {result.data.server_version}</span>
      </Fact>
      <Fact label="Size">
        <span className="tabular">{formatBytes(result.data.size_bytes)}</span>
      </Fact>
      <Fact label="Client image">
        <span className="font-mono text-xs">{result.data.client_image}</span>
      </Fact>
    </>
  );
}

/** The actions that need the list of backups (or not): they are offered once it is known, and without a backup only the others are. */
async function Actions({ serverId, row, canDeploy, sources }: { serverId: string; row: DatabaseRow; canDeploy: boolean; sources: { ref: Ref; label: string }[] }) {
  const { ref, database: db } = row;
  const backups = db.backups ? await databaseBackups(serverId, ref) : undefined;
  const list = backups?.data ?? [];
  return (
    <>
      {list.length > 0 && (
        <>
          <RestoreDialog serverId={serverId} service={ref} database={db.database ?? ref.service} backups={list} canDeploy={canDeploy} />
          <TestRestoreDialog serverId={serverId} service={ref} backups={list} canDeploy={canDeploy} />
          <ProveKeyDialog serverId={serverId} service={ref} canDeploy={canDeploy} />
        </>
      )}
      <CloneDialog serverId={serverId} service={ref} sources={sources} canDeploy={canDeploy} />
      {db.managed && db.has_password && <RotatePasswordDialog serverId={serverId} service={ref} canDeploy={canDeploy} />}
    </>
  );
}

/** A table inside the section's one bordered container: its first and last cells are inset like a row's padding. */
const TABLE_BOX = "overflow-hidden rounded-lg border bg-card [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4";

async function BackupList({ serverId, row, canDeploy }: { serverId: string; row: DatabaseRow; canDeploy: boolean }) {
  const result = await databaseBackups(serverId, row.ref);
  if (result.error !== undefined) return <Notice title="The backup destinations cannot be listed">{result.error}</Notice>;
  const backups: Backup[] = result.data;
  if (backups.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No backup yet. The first one is made at the next scheduled time{canDeploy ? ", or right now with Back up now" : ""}.
      </p>
    );
  }
  return (
    <div className={TABLE_BOX}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Created</TableHead>
            <TableHead className="text-right">Size</TableHead>
            <TableHead className="hidden md:table-cell">Key</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {backups.map((b) => (
            <TableRow key={b.key}>
              <TableCell>
                <RelativeTime at={b.created_at} />
              </TableCell>
              <TableCell className="text-right tabular">{formatBytes(b.size_bytes)}</TableCell>
              <TableCell className="hidden max-w-72 font-mono text-xs text-muted-foreground md:table-cell">
                <span className="flex items-center gap-1">
                  <span className="truncate" title={b.key}>
                    {b.key}
                  </span>
                  <CopyButton value={b.key} label="Copy key" />
                </span>
              </TableCell>
              <TableCell className="text-right">
                <RestoreDialog serverId={serverId} service={row.ref} database={row.database.database ?? row.ref.service} backups={backups} canDeploy={canDeploy} initialBackup={b.key} size="xs" variant="ghost" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** What was proven of this database (the key opens a backup, a backup restores), and the restore tests behind it. */
async function Proofs({ serverId, row }: { serverId: string; row: DatabaseRow }) {
  const [proofs, tests] = await Promise.all([serverProofs(serverId), restoreTests(serverId, row.ref)]);
  const mine: Proof[] = proofs.data ? proofsOf(proofs.data.items, row.ref) : [];
  return (
    <Section title="Proofs">
      <p className="max-w-prose text-sm text-muted-foreground">A backup you never restored is a hope. The last time each was shown to work, and the restore tests.</p>
      {proofs.error !== undefined ? (
        <Notice title="Could not load the proofs">{proofs.error}</Notice>
      ) : mine.length === 0 ? (
        <p className="text-sm">Nothing has been proven yet: prove the key, or test a restore.</p>
      ) : (
        <Ledger>
          {mine.map((p) => (
            <LedgerRow key={p.kind} className="justify-between">
              <span>{proofLabel(p.kind)}</span>
              <RelativeTime at={p.at} className="text-muted-foreground" />
            </LedgerRow>
          ))}
        </Ledger>
      )}
      {tests.error !== undefined ? <Notice title="Could not load the restore tests">{tests.error}</Notice> : <RestoreTests tests={tests.data} />}
    </Section>
  );
}

function RestoreTests({ tests }: { tests: RestoreTest[] }) {
  if (tests.length === 0) return null;
  return (
    <div className={TABLE_BOX}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Restore test</TableHead>
            <TableHead>Backup of</TableHead>
            <TableHead>Result</TableHead>
            <TableHead className="hidden text-right md:table-cell">Tables</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tests.map((t) => {
            const progress = testProgress(t);
            return (
              <TableRow key={t.id}>
                <TableCell>
                  <RelativeTime at={t.started_at} />
                </TableCell>
                <TableCell className="tabular text-muted-foreground">{t.backup_time.slice(0, 16).replace("T", " ")} UTC</TableCell>
                <TableCell>
                  {progress.phase === "running" ? (
                    <StatusBadge view={{ tone: "info", label: "Running", live: true }} />
                  ) : (
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge view={{ tone: progress.phase === "passed" ? "success" : "danger", label: progress.phase === "passed" ? "Passed" : "Failed" }} />
                      {progress.error && <span className="break-words text-xs text-destructive-text">{progress.error}</span>}
                    </span>
                  )}
                </TableCell>
                <TableCell className="hidden text-right tabular md:table-cell">{progress.phase === "running" ? "–" : progress.rows.length}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function RunsSection({
  title,
  description,
  error,
  list,
  empty,
  openFirst,
  highlight,
}: {
  title: string;
  description: string;
  error: string | undefined;
  list: JobRun[];
  empty: string;
  openFirst?: boolean;
  highlight?: string;
}) {
  return (
    <Section title={title}>
      <p className="max-w-prose text-sm text-muted-foreground">{description}</p>
      {error !== undefined ? (
        <Notice title={`Could not load the ${title.toLowerCase()}`}>{error}</Notice>
      ) : list.length === 0 ? (
        <p className="text-sm">{empty}</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <JobRunList runs={list} openFirst={openFirst} highlight={highlight} />
        </div>
      )}
    </Section>
  );
}
