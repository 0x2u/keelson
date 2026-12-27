"use client";

import { ArrowUpCircleIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { dropPreviousPostgresAction, revertPostgresAction, upgradePostgresAction } from "@/app/postgres-actions";
import { RefreshWhile } from "@/components/databases/RefreshWhile";
import { LastUpdate, ServerUpdateCallouts } from "@/components/databases/ServerUpdate";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Fact, Facts } from "@/components/ui/data";
import { Callout, Spinner } from "@/components/ui/feedback";
import { CheckboxField, SelectField } from "@/components/ui/form";
import type { PostgresStatus } from "@/contract/types";
import { postgresView } from "@/lib/database-view-core";
import { formatBytes } from "@/lib/format";
import { endedUpdate, managedText, previousText, runningUpdate, runningUpgrade, upgradeResult, upgradeStep } from "@/lib/postgres-view-core";

/** The managed PostgreSQL of a server: its version, and the way to a newer one and back. */
export function PostgresCard({ serverId, postgres: p, canDeploy }: { serverId: string; postgres: PostgresStatus; canDeploy: boolean }) {
  const running = runningUpgrade(p);
  const step = running && upgradeStep(running);
  const result = upgradeResult(p);
  const newer = p.newer ?? [];
  const updating = runningUpdate(p);
  const updated = endedUpdate(p);
  return (
    <Card>
      <RefreshWhile active={running !== undefined || updating !== undefined} everyMs={2000} />
      <CardHeader
        title={
          <span className="inline-flex flex-wrap items-center gap-2.5">
            PostgreSQL {p.server_version || updating?.from || p.major}
            {!step?.away && updating?.phase !== "restarting" && <StatusBadge view={postgresView(p)} />}
          </span>
        }
        description={managedText(p.databases.length)}
        actions={!running && !updating && !p.previous && p.running && newer.length > 0 && <UpgradeDialog serverId={serverId} current={p.major} versions={newer} canDeploy={canDeploy} />}
      />
      <CardBody className="grid gap-4">
        {step && (
          <Callout tone={step.away ? "warning" : "info"} icon={<Spinner />} title={step.title} role="status">
            {step.text}
          </Callout>
        )}
        {!step && <ServerUpdateCallouts serverId={serverId} engine="postgres" server={p} canDeploy={canDeploy} />}
        {!step && result && (
          <Callout tone={result.tone} title={result.title}>
            {result.text}
          </Callout>
        )}
        {!step && p.previous && (
          <Callout
            tone="info"
            title={`The data of PostgreSQL ${p.previous.version} are kept (${formatBytes(p.previous.size_bytes)})`}
            actions={
              <>
                <RevertDialog serverId={serverId} from={p.major} to={p.previous.version} canDeploy={canDeploy} />
                <DropDialog serverId={serverId} version={p.previous.version} canDeploy={canDeploy} />
              </>
            }
          >
            {previousText(p)}
          </Callout>
        )}
        <Facts columns={4}>
          <Fact label="Size">{p.size_bytes > 0 ? formatBytes(p.size_bytes) : "–"}</Fact>
          <Fact label="Memory">{formatBytes(p.memory_bytes)} at most</Fact>
          <Fact label="Address">
            <span className="font-mono text-xs">{p.host}:5432</span>
          </Fact>
          <Fact label="Volume">
            <span className="font-mono text-xs [overflow-wrap:anywhere]">{p.volume}</span>
          </Fact>
          {updated && (
            <Fact label="Last update">
              <LastUpdate update={updated} />
            </Fact>
          )}
        </Facts>
      </CardBody>
    </Card>
  );
}

function UpgradeDialog({ serverId, current, versions, canDeploy }: { serverId: string; current: number; versions: readonly number[]; canDeploy: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(String(versions[0]));
  const [tryOnly, setTryOnly] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} size="sm">
          <ArrowUpCircleIcon />
          Upgrade
        </GatedButton>
      }
      title={`Upgrade PostgreSQL ${current}?`}
      description="It is tried on a copy first, while everything runs. If that works, the databases stop answering while they are copied, for two to three times as long as the trial. If anything fails, version and data stay as they are."
      confirmLabel={tryOnly ? "Try it" : "Upgrade"}
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => upgradePostgresAction(serverId, Number(version), tryOnly),
          () => {
            setOpen(false);
            toast.success(tryOnly ? `Trying PostgreSQL ${version}` : `Upgrading to PostgreSQL ${version}`);
          },
        )
      }
    >
      <SelectField id={`${id}-version`} label="New version" value={version} onValueChange={setVersion} options={versions.map((v) => ({ value: String(v), label: `PostgreSQL ${v}` }))} />
      <CheckboxField id={`${id}-try`} label="Only try it on a copy" hint="Nothing is interrupted and nothing changes." checked={tryOnly} onCheckedChange={(v) => setTryOnly(v === true)} />
    </ConfirmDialog>
  );
}

function RevertDialog({ serverId, from, to, canDeploy }: { serverId: string; from: number; to: number; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} stepUp variant="ghost" size="sm">
          <Undo2Icon />
          Go back to {to}
        </GatedButton>
      }
      title={`Go back to PostgreSQL ${to}?`}
      description={`The databases are again what they were before the change of version. What was written since is not in them: it stays in the data of version ${from}, which are kept. The databases do not answer for some seconds.`}
      confirmLabel={`Go back to ${to}`}
      destructive
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => revertPostgresAction(serverId, to),
          () => {
            setOpen(false);
            toast.success(`PostgreSQL ${to} runs again`);
          },
        )
      }
    />
  );
}

function DropDialog({ serverId, version, canDeploy }: { serverId: string; version: number; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const { pending, error, run, clear } = useOpAction();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} stepUp variant="danger-ghost" size="sm">
          <Trash2Icon />
          Delete them
        </GatedButton>
      }
      title={`Delete the data of PostgreSQL ${version}?`}
      description={`You can no longer go back to version ${version}. The databases that run now are not touched, and neither are the backups.`}
      confirmLabel="Delete them"
      destructive
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => dropPreviousPostgresAction(serverId),
          () => {
            setOpen(false);
            toast.success("The old data are deleted");
          },
        )
      }
    />
  );
}
