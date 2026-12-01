"use client";

import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { declareSecretAction } from "@/app/project-config-actions";
import { setSecretAction, unsetSecretAction } from "@/app/secret-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { GatedButton } from "@/components/GatedButton";
import { RelativeTime } from "@/components/relative-time";
import { Notice } from "@/components/states";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { checkSecretWrite, type ScopeChoice, type SecretHolder, type SecretsPanel as Panel } from "@/lib/secrets-panel-core";

interface Common {
  serverId: string;
  project: string;
  canEdit: boolean;
}

/** One value, written: never shown again. The scope is where it lives: the most precise scope that has it wins for the service. */
function SetDialog({ serverId, project, name, nameFixed, scopes, declared, open, onOpenChange }: Omit<Common, "canEdit"> & { name: string; nameFixed: boolean; scopes: ScopeChoice[]; declared: readonly string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [typed, setTyped] = useState(name);
  const [scope, setScope] = useState(scopes[0]?.scope ?? "");
  const [value, setValue] = useState("");
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const problem = checkSecretWrite({ scope, name: typed, value }, declared, scopes.map((s) => s.scope));
  const choice = scopes.find((s) => s.scope === scope);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (problem) return;
    op.run(
      () => setSecretAction(serverId, project, scope, typed, value),
      (r) => {
        toast.success(`${typed} ${r.changed.length > 0 ? "saved" : "unchanged"}`, { description: r.stale.length > 0 ? `${r.stale.length} service${r.stale.length === 1 ? "" : "s"} to redeploy to see it` : undefined });
        setValue("");
        onOpenChange(false);
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !op.pending && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{nameFixed ? `Set ${name}` : "Add a build variable"}</DialogTitle>
          <DialogDescription>The value is written to the server and never shown again, here or anywhere. Writing a name that has one replaces it.</DialogDescription>
        </DialogHeader>
        <form id="secret-form" onSubmit={submit} className="space-y-4" autoComplete="off">
          {!nameFixed && (
            <div className="space-y-2">
              <Label htmlFor="secret-name">Name</Label>
              <Input id="secret-name" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} className="font-mono" aria-invalid={tried && problem?.field === "name"} />
              {tried && problem?.field === "name" && <p className="text-sm text-destructive">{problem.message}</p>}
            </div>
          )}
          {scopes.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="secret-scope">Where it applies</Label>
              <select id="secret-scope" value={scope} onChange={(e) => setScope(e.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                {scopes.map((s) => (
                  <option key={s.scope} value={s.scope}>
                    {s.label}
                  </option>
                ))}
              </select>
              {choice && <p className="text-xs text-muted-foreground">{choice.hint}</p>}
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="secret-value">Value</Label>
            <Input id="secret-value" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" spellCheck={false} aria-invalid={tried && problem?.field === "value"} autoFocus={nameFixed} className="font-mono" />
            {tried && problem?.field === "value" && <p className="text-sm text-destructive">{problem.message}</p>}
            {tried && problem?.field === "scope" && <p className="text-sm text-destructive">{problem.message}</p>}
          </div>
          {op.error && (
            <Notice title="Not saved">
              {op.error}
              <StepUpAction error={op.error} />
            </Notice>
          )}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button type="submit" form="secret-form" disabled={op.pending}>
            {op.pending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UnsetButton({ serverId, project, name, holder }: Omit<Common, "canEdit"> & { name: string; holder: SecretHolder }) {
  const [open, setOpen] = useState(false);
  const op = useOpAction();
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Remove ${name} from ${holder.label}`}>
        Remove from {holder.label.toLowerCase()}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remove ${name}?`}
        description={`The value of ${name} stored for "${holder.label}" is deleted. Services that use it see the next scope's value, or none, after their next deployment.`}
        confirmLabel="Remove value"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => unsetSecretAction(serverId, project, holder.scope, name),
            () => {
              toast.success(`${name} removed`);
              setOpen(false);
            },
          )
        }
      />
    </>
  );
}

function SetButton({ label, name, nameFixed, ...rest }: Common & { label: string; name: string; nameFixed: boolean; scopes: ScopeChoice[]; declared: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <GatedButton canDeploy={rest.canEdit} variant="outline" size="sm" onClick={() => setOpen(true)}>
        {nameFixed ? null : <PlusIcon />}
        {label}
      </GatedButton>
      {open && <SetDialog serverId={rest.serverId} project={rest.project} name={name} nameFixed={nameFixed} scopes={rest.scopes} declared={rest.declared} open={open} onOpenChange={setOpen} />}
    </>
  );
}

function Declare({ serverId, project, baseHash, declared, canEdit }: Common & { baseHash: string; declared: readonly string[] }) {
  const [name, setName] = useState("");
  const op = useOpAction();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        op.run(
          () => declareSecretAction(serverId, project, baseHash, [...declared], name),
          () => {
            toast.success(`${name} declared`, { description: "Set a value for it below." });
            setName("");
          },
        );
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="declare-name">Declare a new secret</Label>
        <Input id="declare-name" value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="SESSION_SECRET" spellCheck={false} className="w-60 font-mono" disabled={!canEdit} />
      </div>
      <GatedButton canDeploy={canEdit} type="submit" variant="outline" size="sm" disabled={op.pending || !/^[A-Z_][A-Z0-9_]*$/.test(name) || declared.includes(name)}>
        Declare
      </GatedButton>
      {op.error && (
        <p className="basis-full text-sm text-destructive">
          {op.error} <StepUpAction error={op.error} />
        </p>
      )}
    </form>
  );
}

/**
 * The secrets a service sees: the names the project declares, where each has a value and which one wins, and which ones
 * changed since the service last deployed (it then needs a redeploy to see them). Values are write-only.
 */
export function SecretsPanel({ serverId, project, panel, declared, baseHash, canEdit, redeployHref }: Common & { panel: Panel; declared: readonly string[]; baseHash: string; redeployHref: string }) {
  return (
    <div className="space-y-6">
      {panel.redeploy > 0 && (
        <Notice tone="warning" title="Redeploy needed">
          {panel.redeploy} secret{panel.redeploy === 1 ? "" : "s"} changed since this service last deployed, and it does not see {panel.redeploy === 1 ? "it" : "them"} yet.{" "}
          <Link href={redeployHref} className={INLINE_LINK}>
            Deploy to apply
          </Link>
        </Notice>
      )}
      {panel.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">The project declares no secret. Declare a name below, then set its value.</p>
      ) : (
        <TableCard>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Value</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {panel.rows.map((r) => (
                <TableRow key={r.name}>
                  <TableCell>
                    <span className="font-mono text-xs">{r.name}</span>
                    {r.redeploy && <span className="ml-2 text-xs text-warning-text">Redeploy needed</span>}
                  </TableCell>
                  <TableCell className="text-sm">
                    {r.effective ? (
                      <>
                        Set for {r.effective.label.toLowerCase()}, <RelativeTime at={r.effective.updatedAt} />
                        {r.holders.length > 1 && <p className="text-xs text-muted-foreground">Also in {r.holders.slice(0, -1).map((h) => h.label.toLowerCase()).join(", ")}: overridden.</p>}
                      </>
                    ) : (
                      <span className="text-muted-foreground">Not set</span>
                    )}
                  </TableCell>
                  <TableCell className="space-x-1 text-right whitespace-nowrap">
                    <SetButton serverId={serverId} project={project} canEdit={canEdit} label={r.effective ? "Replace" : "Set"} name={r.name} nameFixed scopes={panel.scopes} declared={declared} />
                    {canEdit && r.holders.map((h) => <UnsetButton key={h.scope} serverId={serverId} project={project} name={r.name} holder={h} />)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
      <Declare serverId={serverId} project={project} baseHash={baseHash} declared={declared} canEdit={canEdit} />
      {panel.orphans.length > 0 && (
        <Notice tone="info" title="Values the project no longer declares">
          <ul className="space-y-1">
            {panel.orphans.map((o) => (
              <li key={`${o.scope}-${o.name}`} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{o.name}</span>
                <span className="text-xs text-muted-foreground">in {o.label.toLowerCase()}</span>
                {canEdit && <UnsetButton serverId={serverId} project={project} name={o.name} holder={o} />}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <div className="space-y-2 pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium">Build variables</h3>
            <p className="text-xs text-muted-foreground">Arguments of this service&apos;s builds. They are not secrets: a build argument ends up in the image&apos;s history.</p>
          </div>
          <SetButton serverId={serverId} project={project} canEdit={canEdit} label="Add a variable" name="" nameFixed={false} scopes={panel.buildScopes} declared={declared} />
        </div>
        {panel.build.length === 0 ? (
          <p className="text-sm text-muted-foreground">None set.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {panel.build.map((b) => (
              <li key={b.name} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs">{b.name}</span>
                <RelativeTime at={b.updatedAt} className="text-xs text-muted-foreground" />
                {canEdit && <UnsetButton serverId={serverId} project={project} name={b.name} holder={b} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
