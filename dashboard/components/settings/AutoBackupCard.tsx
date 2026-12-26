"use client";

import { useState } from "react";
import { toast } from "sonner";
import { backUpDashboardAction, setAutoBackupAction } from "@/app/auto-backup-actions";
import { ActionError, useOpAction } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { FactRows } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { RelativeTime } from "@/components/ui/time";
import { DEFAULT_EVERY, DEFAULT_KEEP, EVERY, KEEP, planSummary, type BackupPlan } from "@/lib/auto-backup-core";
import { formatBytes } from "@/lib/format";

const OFF = "off";

/** Copies made on their own: which server keeps them, how often, how many, and how the last one went. */
export function AutoBackupCard({ plan, servers }: { plan: BackupPlan | undefined; servers: { id: string; name: string }[] }) {
  const save = useOpAction();
  const now = useOpAction();
  const saved = { server: plan?.serverId ?? OFF, every: String(plan?.everyHours ?? DEFAULT_EVERY), keep: String(plan?.keep ?? DEFAULT_KEEP) };
  const [server, setServer] = useState(saved.server);
  const [every, setEvery] = useState(saved.every);
  const [keep, setKeep] = useState(saved.keep);
  const on = saved.server !== OFF;
  const changed = server !== saved.server || (server !== OFF && (every !== saved.every || keep !== saved.keep));
  return (
    <Card>
      <CardHeader
        title="Kept by one of your servers"
        description="The server encrypts the copy with its backup key and stores it where its own backups go. Choose one whose backups go to an s3 connection, so that no single machine holds everything."
        actions={<StatusBadge view={planSummary(plan)} />}
      />
      <CardBody className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <SelectField id="auto-backup-server" label="Server" value={server} onValueChange={setServer} options={[{ value: OFF, label: "Off" }, ...servers.map((s) => ({ value: s.id, label: s.name }))]} />
          <SelectField id="auto-backup-every" label="How often" value={every} onValueChange={setEvery} options={EVERY} disabled={server === OFF} />
          <SelectField id="auto-backup-keep" label="Copies that stay" value={keep} onValueChange={setKeep} options={KEEP} disabled={server === OFF} />
        </div>
        {on && plan?.lastError && (
          <Callout tone="danger" title="The last copy failed">
            {plan.lastError}. It is tried again every hour.
          </Callout>
        )}
        {on && !plan?.lastError && plan?.offServer === false && (
          <Callout tone="warning" title="The copies stay on that server">
            They are lost with it. Send its backups to an s3 connection, in its <em>Settings</em> tab.
          </Callout>
        )}
        {plan?.lastOkAt && plan.lastKey && (
          <FactRows
            rows={[
              { key: "last", label: "Last copy", value: <><RelativeTime at={plan.lastOkAt} /> · {formatBytes(plan.lastSize ?? 0)}</> },
              { key: "key", label: "Stored as", value: <Code>{plan.lastKey}</Code> },
            ]}
          />
        )}
        <ActionError error={save.error ?? now.error} />
      </CardBody>
      <CardFooter>
        {on && (
          <Button loading={now.pending} disabled={save.pending} onClick={() => now.run(() => backUpDashboardAction(), () => void toast.success("The dashboard is backed up"))}>
            <ICONS.backup />
            Back up now
          </Button>
        )}
        <Button
          variant="primary"
          disabled={!changed || now.pending}
          loading={save.pending}
          onClick={() => save.run(() => setAutoBackupAction(server === OFF ? null : server, every, keep), () => void toast.success(server === OFF ? "Automatic copies off" : "Automatic copies on, the first one is stored"))}
        >
          {server === OFF ? "Save" : "Save and back up"}
        </Button>
      </CardFooter>
    </Card>
  );
}
