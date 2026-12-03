"use client";

import { ChevronRightIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { declareSecretAction } from "@/app/project-config-actions";
import { setSecretAction, unsetSecretAction } from "@/app/secret-actions";
import { ActionError, ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { describeField, Field, Input, SelectField, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/overlay";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import { checkSecretWrite, type ScopeChoice, type SecretHolder, type SecretsPanel as Panel } from "@/lib/secrets-panel-core";
import { cn } from "@/lib/utils";

interface Common {
  serverId: string;
  project: string;
}

/** A value to remove: the name and the scope that holds it. */
type Removal = { name: string; holder: SecretHolder };

/** One value, written: never shown again. The scope is where it lives: the most precise scope that has it wins for the service. */
function SetDialog({ serverId, project, name, nameFixed, scopes, declared, open, onOpenChange }: Common & { name: string; nameFixed: boolean; scopes: ScopeChoice[]; declared: readonly string[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId();
  const [typed, setTyped] = useState(name);
  const [scope, setScope] = useState(scopes[0]?.scope ?? "");
  const [value, setValue] = useState("");
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const problem = checkSecretWrite({ scope, name: typed, value }, declared, scopes.map((s) => s.scope));
  const shown = tried ? problem : undefined;
  const choice = scopes.find((s) => s.scope === scope);

  function submit(e: FormEvent) {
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
        <DialogHeader
          title={nameFixed ? `Set ${name}` : "Add a build variable"}
          description="The value is written to the server and never shown again, here or anywhere. Writing a name that has one replaces it."
        />
        <form id={`${id}-form`} noValidate onSubmit={submit} autoComplete="off" className="contents">
          <DialogBody className="grid gap-4">
            {!nameFixed && <TextField id={`${id}-name`} label="Name" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} mono placeholder="NODE_ENV" error={shown?.field === "name" ? shown.message : undefined} />}
            {scopes.length > 1 && <SelectField id={`${id}-scope`} label="Where it applies" value={scope} onValueChange={setScope} options={scopes.map((s) => ({ value: s.scope, label: s.label }))} hint={choice?.hint} error={shown?.field === "scope" ? shown.message : undefined} />}
            <Field id={`${id}-value`} label="Value" error={shown?.field === "value" ? shown.message : nameFixed && shown?.field === "name" ? shown.message : undefined}>
              <Input
                type="password"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                autoFocus={nameFixed}
                className="font-mono text-[13px]"
                {...describeField(`${id}-value`, false, shown?.field === "value" || (nameFixed && shown?.field === "name") ? shown.message : undefined)}
              />
            </Field>
            <ActionError error={op.error} />
          </DialogBody>
        </form>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={op.pending}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} variant="primary" loading={op.pending}>
            {nameFixed ? `Save ${name}` : "Save variable"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Set or Replace one name (or add a build variable): a gated button that opens the dialog. */
function SetButton({ serverId, project, canEdit, label, name, nameFixed, scopes, declared, variant = "secondary" }: Common & { canEdit: boolean; label: string; name: string; nameFixed: boolean; scopes: ScopeChoice[]; declared: readonly string[]; variant?: "secondary" | "ghost" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <GatedButton canDeploy={canEdit} variant={variant} size="xs" onClick={() => setOpen(true)} aria-label={nameFixed ? `${label} ${name}` : undefined}>
        {!nameFixed && <PlusIcon />}
        {label}
      </GatedButton>
      {open && <SetDialog serverId={serverId} project={project} name={name} nameFixed={nameFixed} scopes={scopes} declared={declared} open={open} onOpenChange={setOpen} />}
    </>
  );
}

/** The menu of the values a name holds, each one removable. */
function RemoveMenu({ name, holders, onRemove }: { name: string; holders: SecretHolder[]; onRemove: (r: Removal) => void }) {
  if (holders.length === 0) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`More for ${name}`}>
          <EllipsisIcon />
        </Button>
      </MenuTrigger>
      <MenuContent className="w-72">
        <MenuLabel>Remove a value</MenuLabel>
        {holders.map((h) => (
          <MenuItem key={h.scope} tone="danger" onSelect={() => onRemove({ name, holder: h })} aria-label={`Remove ${name} from ${h.label}`}>
            <ICONS.secret />
            From {h.label.toLowerCase()}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** Where a value comes from: the scope that wins, the ones it overrides struck through under it. */
function Provenance({ holders, effective }: { holders: SecretHolder[]; effective?: SecretHolder }) {
  if (!effective) return <Badge tone="warning">Not set</Badge>;
  const overridden = holders.filter((h) => h !== effective);
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="success">
          <ICONS.secret aria-hidden /> Set
        </Badge>
        <span className="text-[13px] text-fg">{effective.label}</span>
        <RelativeTime at={effective.updatedAt} className="text-xs text-faint" />
      </div>
      {overridden.length > 0 && (
        <p className="text-xs text-muted">
          Overrides{" "}
          {overridden
            .slice()
            .reverse()
            .map((h, i) => (
              <span key={h.scope}>
                {i > 0 && ", "}
                <span className="line-through decoration-faint">{h.label.toLowerCase()}</span>
              </span>
            ))}
        </p>
      )}
    </div>
  );
}

/** The order in which values override one another, weakest first: the most precise scope wins. */
function Precedence({ scopes }: { scopes: ScopeChoice[] }) {
  const order = scopes.slice().reverse();
  return (
    <ol aria-label="Which value wins, weakest first" className="flex flex-wrap items-center gap-1 text-xs text-muted">
      {order.map((s, i) => (
        <li key={s.scope} className="flex items-center gap-1">
          {i > 0 && <ChevronRightIcon className="size-3 text-faint" aria-hidden />}
          <span className={cn("rounded-md px-1.5 py-0.5", i === order.length - 1 ? "bg-accent-soft font-medium text-accent-text" : "bg-raised shadow-[inset_0_0_0_1px_var(--line)]")}>{s.kind === "service" ? "This service" : s.kind === "env" ? "Environment" : s.kind === "preview" ? "Preview template" : s.kind === "project" ? "Project" : "Server"}</span>
        </li>
      ))}
      <li className="pl-1 text-faint">wins</li>
    </ol>
  );
}

function Declare({ serverId, project, baseHash, declared, canEdit }: Common & { canEdit: boolean; baseHash: string; declared: readonly string[] }) {
  const id = useId();
  const [name, setName] = useState("");
  const op = useOpAction();
  const valid = /^[A-Z_][A-Z0-9_]*$/.test(name) && !declared.includes(name);
  return (
    <form
      noValidate
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        op.run(
          () => declareSecretAction(serverId, project, baseHash, [...declared], name),
          () => {
            toast.success(`${name} declared`, { description: "Set a value for it in the list." });
            setName("");
          },
        );
      }}
    >
      <label htmlFor={`${id}-name`} className="text-[13px] font-medium text-fg">
        Declare a new secret
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input id={`${id}-name`} value={name} onChange={(e) => setName(e.target.value.toUpperCase())} placeholder="SESSION_SECRET" spellCheck={false} autoComplete="off" className="h-8 w-full font-mono text-[13px] sm:w-64" disabled={!canEdit} aria-describedby={`${id}-hint`} />
        <GatedButton canDeploy={canEdit} type="submit" size="sm" loading={op.pending} disabled={!valid}>
          Declare
        </GatedButton>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted">
        {declared.includes(name) ? `${name} is already declared.` : "Adds the name to secrets: in the project's file; its value is set afterwards."}
      </p>
      <ActionError error={op.error} />
    </form>
  );
}

/**
 * The variables and secrets a service sees: the names the project declares, where each has a value and which one wins, which
 * changed since the service last deployed (it needs a redeploy to see them), the build variables, and stored values no name
 * declares any more. Values are write-only.
 */
export function SecretsPanel({ serverId, project, panel, declared, baseHash, canEdit, redeployHref }: Common & { canEdit: boolean; panel: Panel; declared: readonly string[]; baseHash: string; redeployHref: string }) {
  const [removing, setRemoving] = useState<Removal | null>(null);
  const op = useOpAction();
  const common = { serverId, project, canEdit, declared };
  return (
    <div className="grid gap-4">
      {panel.redeploy > 0 && (
        <Callout
          tone="warning"
          title="Redeploy needed"
          actions={
            <GatedButton canDeploy={canEdit} size="sm" asChild={canEdit}>
              {canEdit ? (
                <Link href={redeployHref}>
                  <ICONS.deploy /> Deploy to apply
                </Link>
              ) : (
                "Deploy to apply"
              )}
            </GatedButton>
          }
        >
          {panel.redeploy} secret{panel.redeploy === 1 ? "" : "s"} changed since this service last deployed, and it does not see {panel.redeploy === 1 ? "it" : "them"} yet.
        </Callout>
      )}

      <Card>
        <CardHeader title="Secrets" description="Declared in the project's file. A value is written, never read back." />
        <div className="px-5 pb-4">
          <Precedence scopes={panel.scopes} />
        </div>
        {panel.rows.length === 0 ? (
          <div className="border-t">
            <EmptyState icon={<ICONS.secret />} title="No secret declared" description="The project declares no secret. Declare a name below, then set its value." />
          </div>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Name</TH>
                <TH>Value comes from</TH>
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {panel.rows.map((r) => (
                <TR key={r.name}>
                  <TD className="align-top">
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <span className="font-mono text-[12.5px] font-medium text-fg">{r.name}</span>
                      {r.redeploy && <Badge tone="warning">Redeploy needed</Badge>}
                    </div>
                  </TD>
                  <TD className="align-top">
                    <Provenance holders={r.holders} effective={r.effective} />
                  </TD>
                  <TD className="text-right align-top whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <SetButton {...common} label={r.effective ? "Replace" : "Set"} name={r.name} nameFixed scopes={panel.scopes} />
                      {canEdit && <RemoveMenu name={r.name} holders={r.holders} onRemove={setRemoving} />}
                    </div>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <div className="rounded-b-xl border-t bg-raised/40 px-5 py-4">
          <Declare {...common} baseHash={baseHash} />
        </div>
      </Card>

      {panel.orphans.length > 0 && (
        <Callout tone="info" title="Values the project no longer declares">
          <p>They do nothing: remove them, or declare their name again.</p>
          <ul className="mt-2 grid gap-1">
            {panel.orphans.map((o) => (
              <li key={`${o.scope}-${o.name}`} className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs text-fg">{o.name}</span>
                <span className="text-xs">in {o.label.toLowerCase()}</span>
                {canEdit && (
                  <Button variant="danger-ghost" size="xs" onClick={() => setRemoving({ name: o.name, holder: o })} aria-label={`Remove ${o.name} from ${o.label}`}>
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Callout>
      )}

      <Card>
        <CardHeader
          title="Build variables"
          description="Arguments of this service's builds. They are not secrets: a build argument ends up in the image's history."
          actions={<SetButton {...common} label="Add a variable" name="" nameFixed={false} scopes={panel.buildScopes} />}
        />
        {panel.build.length === 0 ? (
          <p className="border-t px-5 py-4 text-[13px] text-muted">None set.</p>
        ) : (
          <ul className="divide-y border-t">
            {panel.build.map((b) => (
              <li key={b.name} className="flex items-center gap-3 px-5 py-2.5">
                <span className="font-mono text-[12.5px] font-medium text-fg">{b.name}</span>
                <RelativeTime at={b.updatedAt} className="text-xs text-faint" />
                <span className="ml-auto flex items-center gap-1">
                  <SetButton {...common} variant="ghost" label="Replace" name={b.name} nameFixed scopes={panel.buildScopes} />
                  {canEdit && (
                    <Button variant="danger-ghost" size="xs" onClick={() => setRemoving({ name: b.name, holder: b })} aria-label={`Remove ${b.name} from ${b.label}`}>
                      Remove
                    </Button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next) {
            setRemoving(null);
            op.clear();
          }
        }}
        title={removing ? `Remove ${removing.name}?` : "Remove"}
        description={removing ? `The value of ${removing.name} stored for "${removing.holder.label}" is deleted. Services that use it see the next scope's value, or none, after their next deployment.` : ""}
        confirmLabel="Remove value"
        destructive
        pending={op.pending}
        error={op.error}
        onConfirm={() => {
          if (!removing) return;
          const { name, holder } = removing;
          op.run(
            () => unsetSecretAction(serverId, project, holder.scope, name),
            () => {
              toast.success(`${name} removed`);
              setRemoving(null);
            },
          );
        }}
      />
    </div>
  );
}
