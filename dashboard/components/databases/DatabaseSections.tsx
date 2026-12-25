import Link from "next/link";
import type { Backup, BackupInfo, JobRun, Live, Proof, RestoreTest } from "@/contract/types";
import { JobRunList } from "@/components/jobs/JobRunList";
import { ProveKeyDialog } from "@/components/databases/ProveKeyDialog";
import { RestoreDialog } from "@/components/databases/RestoreDialog";
import { restoreTestView } from "@/components/databases/RestoreTestStatus";
import { TestRestoreDialog } from "@/components/databases/TestRestoreDialog";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardList, CardRow } from "@/components/ui/card";
import { Code, CopyButton } from "@/components/ui/code";
import { Fact, Facts } from "@/components/ui/data";
import { Callout, EmptyState, Skeleton } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { describeSchedule } from "@/lib/cron-describe";
import type { Loaded } from "@/lib/data";
import { destinationLabel, engineLabel, isLocalDestination, proofLabel, proofsOf, retentionText, type DatabaseRow } from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";
import { serverTabHref } from "@/lib/nav-core";
import { testProgress } from "@/lib/readiness-run-core";
import { serverProofs } from "@/lib/server-data";
import { databaseBackups, restoreTests } from "@/lib/service-data";

// The parts of a database's page. The ones that read the agent (backups at the destination, the live probe, the proofs) are
// async server components the page streams in separately, each showing its own error.

const KIND_LABEL = { "pre-deploy": "Before a deployment", "pre-restore": "Before a restore" } as const;

/** The database's own facts (its engine's version, its size), measured through a throwaway container. */
export async function LiveFacts({ live, engine }: { live: Promise<Loaded<Live>>; engine: string }) {
  const result = await live;
  if (result.error !== undefined) {
    return (
      <Fact label="Live" className="sm:col-span-2">
        <span className="text-danger-text">The database cannot be reached: {result.error}</span>
      </Fact>
    );
  }
  return (
    <>
      {engine === "volume" ? (
        <Fact label="Files">
          <span className="tabular">{result.data.files?.toLocaleString("en-US") ?? "–"}</span>
        </Fact>
      ) : (
        <Fact label="Server version">
          <span className="tabular">{engineLabel({ engine })} {result.data.server_version}</span>
        </Fact>
      )}
      <Fact label="Size">
        <span className="tabular">{formatBytes(result.data.size_bytes)}</span>
      </Fact>
      <Fact label="Client image" className="sm:col-span-2">
        <span className="font-mono text-xs [overflow-wrap:anywhere]">{result.data.client_image}</span>
      </Fact>
    </>
  );
}

export function LiveFactsSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading the database server" className="grid gap-2">
      <Skeleton className="h-3 w-20" />
      <Skeleton className="h-4 w-40" />
    </div>
  );
}

/** The size of the database now, for the figures at the top. */
export async function LiveSize({ live }: { live: Promise<Loaded<Live>> }) {
  const result = await live;
  if (result.error !== undefined) return <span className="text-base font-medium tracking-normal text-faint" title={result.error}>Unreachable</span>;
  return <>{formatBytes(result.data.size_bytes)}</>;
}

/** How the database is backed up, from its file. */
export function BackupSettings({ backups, serverId }: { backups: BackupInfo | undefined; serverId: string }) {
  if (!backups) {
    return (
      <Callout tone="warning" title="No backup configured">
        This database is declared without a backup section, so nothing is scheduled. Add one to its service in the project&apos;s file.
      </Callout>
    );
  }
  const settings = (
    <Card>
      <CardBody className="pt-5">
        <Facts columns={3}>
          <Fact label="Schedule" hint={backups.schedule ? `${describeSchedule(backups.schedule)}${backups.timezone ? ` · ${backups.timezone}` : ""}` : undefined}>
            {backups.schedule ? <Code>{backups.schedule}</Code> : "None: backups are made on demand"}
          </Fact>
          <Fact label="Next run">{backups.paused ? "Paused" : backups.next_run ? <RelativeTime at={backups.next_run} future /> : "–"}</Fact>
          <Fact label="Retention">{retentionText(backups)}</Fact>
          <Fact label="Destinations" className="sm:col-span-2">
            {backups.destinations.length === 0 ? (
              "None"
            ) : (
              <ul className="grid gap-1.5">
                {backups.destinations.map((d) => (
                  <li key={d} className="flex min-w-0 items-center gap-2" title={d}>
                    {isLocalDestination(d) ? <ICONS.disk className="size-3.5 shrink-0 text-faint" aria-hidden /> : <ICONS.cloud className="size-3.5 shrink-0 text-faint" aria-hidden />}
                    <span className="[overflow-wrap:anywhere]">{destinationLabel(d)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Fact>
          <Fact label="Encrypted to">
            {backups.recipients} {backups.recipients === 1 ? "key" : "keys"}
          </Fact>
        </Facts>
      </CardBody>
    </Card>
  );
  if (backups.recipients > 0) return settings;
  return (
    <div className="grid gap-4">
      <Callout tone="danger" title="These backups have no key, so every one fails" actions={
          <Button asChild size="sm">
            <Link href={`${serverTabHref(serverId, "settings")}#backups`}>Set the server&apos;s key</Link>
          </Button>
        }>
        A backup is only kept encrypted. Give the server a key, used by all its databases, or this database its own.
      </Callout>
      {settings}
    </div>
  );
}

/**
 * The actions that need the list of backups: offered once it is known, and only when there is a backup to use. `restorable`
 * false: the agent is too old to restore this engine.
 */
export async function BackupActions({ serverId, row, canDeploy, only, restorable = true }: { serverId: string; row: DatabaseRow; canDeploy: boolean; only: "restore" | "proofs"; restorable?: boolean }) {
  if (!row.database.backups || (only === "restore" && !restorable)) return null;
  const result = await databaseBackups(serverId, row.ref);
  const list = result.data ?? [];
  if (list.length === 0) return null;
  if (only === "restore") return <RestoreDialog serverId={serverId} service={row.ref} info={row.database} backups={list} canDeploy={canDeploy} size="md" />;
  return (
    <>
      <TestRestoreDialog serverId={serverId} service={row.ref} engine={row.database.engine} backups={list} canDeploy={canDeploy} />
      <ProveKeyDialog serverId={serverId} service={row.ref} canDeploy={canDeploy} />
    </>
  );
}

/** The backups at the database's destinations, newest first, each restorable. */
export async function BackupList({ serverId, row, canDeploy, restorable = true }: { serverId: string; row: DatabaseRow; canDeploy: boolean; restorable?: boolean }) {
  const result = await databaseBackups(serverId, row.ref);
  if (result.error !== undefined) {
    return (
      <Callout tone="danger" title="The backup destinations cannot be listed">
        {result.error}
      </Callout>
    );
  }
  const backups: Backup[] = result.data;
  if (backups.length === 0) {
    return (
      <Card>
        <EmptyState icon={<ICONS.backup />} title="No backup yet" description={`The first one is made at the next scheduled time${canDeploy ? ", or right now with Back up now" : ""}.`} />
      </Card>
    );
  }
  const total = backups.reduce((sum, b) => sum + b.size_bytes, 0);
  return (
    <Card className="overflow-hidden">
      <CardHeader titleAs="h3" title={`${backups.length} ${backups.length === 1 ? "backup" : "backups"}`} description={`${formatBytes(total)} in all`} />
      <Table>
        <THead className="[&_tr]:border-t">
          <TR>
            <TH>Created</TH>
            <TH className="text-right">Size</TH>
            <TH className="hidden sm:table-cell">Why</TH>
            <TH className="hidden md:table-cell">Key</TH>
            <TH className="text-right">
              <span className="sr-only">Actions</span>
            </TH>
          </TR>
        </THead>
        <TBody>
          {backups.map((b) => (
            <TR key={b.key}>
              <TD className="whitespace-nowrap">
                <RelativeTime at={b.created_at} className="text-fg" />
                <p className="tabular text-xs text-faint">{b.created_at.slice(0, 16).replace("T", " ")} UTC</p>
              </TD>
              <TD className="tabular text-right whitespace-nowrap">{formatBytes(b.size_bytes)}</TD>
              <TD className="hidden sm:table-cell">{b.kind ? <Badge tone="outline">{KIND_LABEL[b.kind]}</Badge> : <span className="text-muted">Scheduled or manual</span>}</TD>
              <TD className="hidden max-w-72 md:table-cell">
                <span className="flex min-w-0 items-center gap-1 font-mono text-xs text-muted">
                  <span className="truncate" title={b.key}>
                    {b.key}
                  </span>
                  <CopyButton value={b.key} label="Copy key" />
                </span>
              </TD>
              <TD className="text-right">
                {restorable && <RestoreDialog serverId={serverId} service={row.ref} info={row.database} backups={backups} canDeploy={canDeploy} initialBackup={b.key} size="xs" variant="ghost" />}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}

/** What was proven of this database (the key opens a backup, a backup restores), and the restore tests behind it. */
export async function Proofs({ serverId, row }: { serverId: string; row: DatabaseRow }) {
  const [proofs, tests] = await Promise.all([serverProofs(serverId), restoreTests(serverId, row.ref)]);
  const mine: Proof[] = proofs.data ? proofsOf(proofs.data.items, row.ref) : [];
  return (
    <div className="grid gap-4">
      {proofs.error !== undefined ? (
        <Callout tone="danger" title="Could not load the proofs">
          {proofs.error}
        </Callout>
      ) : mine.length === 0 ? (
        <Callout tone="warning" title="Nothing has been proven yet">
          Prove the key, or test a restore: a backup you never restored is a hope.
        </Callout>
      ) : (
        <Card>
          <CardList className="border-t-0">
            {mine.map((p) => (
              <CardRow key={p.kind} className="justify-between text-[13px]">
                <span className="flex items-center gap-2.5 font-medium text-fg">
                  <span className="flex size-6 items-center justify-center rounded-md bg-success-soft text-success-text">
                    {p.kind === "key" ? <ICONS.secret className="size-3.5" aria-hidden /> : <ICONS.backup className="size-3.5" aria-hidden />}
                  </span>
                  {proofLabel(p.kind)}
                </span>
                <RelativeTime at={p.at} className="text-muted" />
              </CardRow>
            ))}
          </CardList>
        </Card>
      )}
      {tests.error !== undefined ? (
        <Callout tone="danger" title="Could not load the restore tests">
          {tests.error}
        </Callout>
      ) : (
        <RestoreTests tests={tests.data} engine={row.database.engine} />
      )}
    </div>
  );
}

const TESTS_DID: Record<string, string> = {
  sqlite: "Each checked a backup and compared its tables with the live file.",
  volume: "Each read a backup to its end and compared its files with the volume.",
};

function RestoreTests({ tests, engine }: { tests: RestoreTest[]; engine: string }) {
  if (tests.length === 0) return null;
  const volume = engine === "volume";
  return (
    <Card className="overflow-hidden">
      <CardHeader titleAs="h3" title="Restore tests" description={TESTS_DID[engine] ?? "Each restored a backup into a scratch database and compared its tables with the live one."} />
      <Table>
        <THead className="[&_tr]:border-t">
          <TR>
            <TH>Started</TH>
            <TH>Backup of</TH>
            <TH>Result</TH>
            <TH className="hidden text-right md:table-cell">{volume ? "Files" : "Tables"}</TH>
          </TR>
        </THead>
        <TBody>
          {tests.map((t) => {
            const progress = testProgress(t, engine);
            const rows = progress.phase === "running" ? [] : progress.rows;
            const counted = volume ? rows.find((r) => r.table === "Files")?.backup : rows.length;
            return (
              <TR key={t.id}>
                <TD className="whitespace-nowrap">
                  <RelativeTime at={t.started_at} />
                </TD>
                <TD className="tabular whitespace-nowrap text-muted">{t.backup_time.slice(0, 16).replace("T", " ")} UTC</TD>
                <TD>
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge view={restoreTestView(t)} />
                    {progress.phase === "failed" && progress.error && <span className="text-xs text-danger-text [overflow-wrap:anywhere]">{progress.error}</span>}
                  </span>
                </TD>
                <TD className="tabular hidden text-right md:table-cell">{progress.phase === "running" ? "–" : (counted ?? "–")}</TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </Card>
  );
}

/** A list of runs (backups, restores) with its own empty and error states. */
export function RunsSection({
  title,
  description,
  error,
  list,
  empty,
  openFirst,
  highlight,
  id,
}: {
  title: string;
  description: string;
  error: string | undefined;
  list: JobRun[];
  empty: string;
  openFirst?: boolean;
  highlight?: string;
  id?: string;
}) {
  return (
    <Section title={title} description={description} id={id}>
      {error !== undefined ? (
        <Callout tone="danger" title={`Could not load the ${title.toLowerCase()}`}>
          {error}
        </Callout>
      ) : list.length === 0 ? (
        <Card>
          <EmptyState size="row" icon={<ICONS.history />} title={empty} />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <JobRunList runs={list} openFirst={openFirst} highlight={highlight} />
        </Card>
      )}
    </Section>
  );
}
