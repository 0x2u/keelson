import { KeyRoundIcon } from "lucide-react";
import type { Metadata } from "next";
import { AutoBackupCard } from "@/components/settings/AutoBackupCard";
import { DownloadCopyButton } from "@/components/settings/DownloadCopyButton";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { Callout } from "@/components/ui/feedback";
import { MetaItem, PageBody, PageHeader, Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { backupPlan } from "@/lib/auto-backup";
import { lastBackupAt } from "@/lib/dashboard-backup";
import { keySource, masterKeyFile } from "@/lib/env";
import { dashboardBackupItem, STALE_AFTER_DAYS } from "@/lib/readiness-core";
import { listServers } from "@/lib/servers";
import { requireSession } from "@/lib/session";
import { READINESS } from "@/lib/status-core";

export const metadata: Metadata = { title: "Backup" };
export const dynamic = "force-dynamic";

export default async function BackupSettingsPage() {
  await requireSession();
  const last = lastBackupAt();
  const plan = backupPlan();
  const item = dashboardBackupItem(last, Date.now()); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const view = READINESS[item.state];
  return (
    <>
      <PageHeader
        title="Backup"
        status={
          <span data-testid="backup-state" data-state={item.state}>
            <StatusBadge view={view} />
          </span>
        }
        description="This dashboard keeps its servers, tokens and settings in one file on one machine. Have a server keep copies of it, or download one now and then: without any, losing that machine means adding every server again."
        meta={<MetaItem>{last === null ? "Never backed up" : <>Last copy <RelativeTime at={last} /></>}</MetaItem>}
      />
      <PageBody>
        <Section id="automatic" title="Automatic copies">
          {/* What is saved comes back as a new plan: the form starts from it. */}
          <AutoBackupCard key={`${plan?.serverId}:${plan?.everyHours}:${plan?.keep}`} plan={plan} servers={listServers().filter((s) => s.canDeploy).map((s) => ({ id: s.id, name: s.name }))} />
        </Section>

        <Section id="download" title="Download a copy">
          <Card>
            <div className="flex flex-col gap-5 p-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] leading-5 text-muted">
                  A consistent copy of the dashboard&apos;s database, made while it runs. It needs your password and an authenticator code (unlock changes first), and is recorded in the audit log. A copy older than {STALE_AFTER_DAYS.dashboardBackup} days counts as out of date in the readiness checklist.
                </p>
                <p className="mt-2 text-[13px] text-fg">{item.detail}</p>
              </div>
              <div className="shrink-0">
                <DownloadCopyButton label={last === null ? "Download a copy" : "Download a new copy"} />
              </div>
            </div>
          </Card>
        </Section>

        <Callout tone="warning" icon={<KeyRoundIcon />} title="The key is not in the copy">
          Server credentials and secrets in the copy are encrypted with the master key, which is never part of the download: a copy cannot be opened without it.{" "}
          {keySource() === "environment" ? (
            <>
              Here the key is the <Code>KEELSON_DASHBOARD_KEY</Code> environment variable of the dashboard: save its value separately (a password manager is fine).
            </>
          ) : (
            <>
              Keelson generated the key and keeps it in <Code>{masterKeyFile()}</Code>, next to the database. The recovery file offered at setup holds a copy: keep it apart from the data volume, so that losing the volume does not lose the key.
            </>
          )}{" "}
          Signed-in sessions are not in the copy either, so sign in again after a restore.
        </Callout>

        <Section id="restore" title="Restoring a copy">
          <Card>
            <CardHeader title="Three steps on the host" description="Every server, token and setting is back afterwards." />
            <CardBody>
              <ol className="grid gap-3 text-[13px] leading-6 text-muted">
                <li className="flex gap-3">
                  <Num n={1} />
                  <span>Stop the dashboard.</span>
                </li>
                <li className="flex gap-3">
                  <Num n={2} />
                  <span>
                    Put the copy in the data directory as <Code>dashboard.db</Code> (the directory named by <Code>KEELSON_DASHBOARD_DATA_DIR</Code>). One that a server kept is opened with its backup key first: <Code>age -d -i key.txt copy.db.gz.age | gunzip &gt; dashboard.db</Code>.
                  </span>
                </li>
                <li className="flex gap-3">
                  <Num n={3} />
                  <span>
                    Start it with the same master key: the <Code>KEELSON_DASHBOARD_KEY</Code> variable, or <Code>master.key</Code> in that directory.
                  </span>
                </li>
              </ol>
              <p className="mt-4 border-t pt-4 text-xs leading-5 text-muted">
                The admin password set in the browser is not in the copy: set it again at the first visit, or start with <Code>KEELSON_ADMIN_PASSWORD_HASH</Code>.
              </p>
            </CardBody>
          </Card>
        </Section>
      </PageBody>
    </>
  );
}

function Num({ n }: { n: number }) {
  return (
    <span aria-hidden className="tabular mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-raised text-[11px] font-medium text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]">
      {n}
    </span>
  );
}
