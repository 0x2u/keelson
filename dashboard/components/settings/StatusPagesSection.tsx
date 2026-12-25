"use client";

import { ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { deleteStatusPageAction, saveStatusPageAction } from "@/app/status-page-actions";
import { ActionError, ConfirmDialog, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardList, CardRow } from "@/components/ui/card";
import { CopyField } from "@/components/ui/code";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/feedback";
import { Checkbox, Input, Label, TextAreaField, TextField } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import type { Choice } from "@/lib/status-page-choices-core";
import { checkStatusPage, componentKey, slugOf, statusPath, type StatusPage, type StatusPageProblems } from "@/lib/status-page-core";

/** The public status pages: their addresses, and making, changing and deleting one. */
export function StatusPagesSection({ pages, services, origin }: { pages: StatusPage[]; services: Choice[]; origin: string }) {
  const [editing, setEditing] = useState<{ page: StatusPage | null } | null>(null);
  const add = (
    <Button variant="primary" size="sm" disabled={services.length === 0} onClick={() => setEditing({ page: null })}>
      <PlusIcon /> New page
    </Button>
  );
  return (
    <Card>
      {pages.length === 0 ? (
        <EmptyState icon={<ICONS.activity />} title="No status page" description={services.length === 0 ? "A page shows services that run in containers: deploy one first." : "Choose the services your visitors care about and share the address."} actions={add} />
      ) : (
        <>
          <CardHeader title="Pages" actions={add} />
          <CardList>
            {pages.map((page) => (
              <CardRow key={page.slug} className="flex-wrap gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-48">
                  <p className="truncate text-sm font-medium">{page.title}</p>
                  <p className="truncate text-xs text-muted">{page.components.map((c) => c.label).join(", ")}</p>
                </div>
                <CopyField value={`${origin}${statusPath(page.slug)}`} label="address" className="max-w-full basis-72" />
                <span className="flex items-center gap-1">
                  <Button asChild variant="ghost" size="sm">
                    <a href={statusPath(page.slug)} target="_blank" rel="noreferrer">
                      Open <ExternalLinkIcon />
                    </a>
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setEditing({ page })}>
                    Edit
                  </Button>
                  <DeleteButton page={page} />
                </span>
              </CardRow>
            ))}
          </CardList>
        </>
      )}
      {editing && <StatusPageDialog key={editing.page?.slug ?? "new"} page={editing.page} services={services} origin={origin} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function DeleteButton({ page }: { page: StatusPage }) {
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
        <Button variant="danger-ghost" size="sm" aria-label={`Delete ${page.title}`}>
          Delete
        </Button>
      }
      title={`Delete ${page.title}?`}
      description="Its address stops answering. The services and what was recorded of them do not change."
      confirmLabel="Delete page"
      destructive
      pending={pending}
      error={error}
      onConfirm={() => run(() => deleteStatusPageAction(page.slug), () => { setOpen(false); toast.success("Status page deleted"); })}
    />
  );
}

function StatusPageDialog({ page, services, origin, onClose }: { page: StatusPage | null; services: Choice[]; origin: string; onClose: () => void }) {
  const base = useId();
  const { pending, error, run } = useOpAction();
  const [title, setTitle] = useState(page?.title ?? "");
  const [slug, setSlug] = useState<string | null>(page?.slug ?? null);
  const [message, setMessage] = useState(page?.message ?? "");
  // A service that is gone stays in the list, so that it can be taken off.
  const known = new Set(services.map((s) => s.key));
  const gone = (page?.components ?? []).filter((c) => !known.has(componentKey(c))).map((c) => ({ ...c, key: componentKey(c), where: `${c.project}/${c.service} · ${c.env} · not found` }));
  const choices = [...gone, ...services];
  const [labels, setLabels] = useState<Record<string, string>>(() => Object.fromEntries((page?.components ?? []).map((c) => [componentKey(c), c.label])));
  const [problems, setProblems] = useState<StatusPageProblems>({});
  const address = slug ?? slugOf(title);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    // Kept in the order they were chosen: it is the order of the page.
    const components = Object.entries(labels).flatMap(([key, label]) => {
      const c = choices.find((s) => s.key === key);
      return c ? [{ server: c.server, project: c.project, service: c.service, env: c.env, label }] : [];
    });
    const checked = checkStatusPage({ slug: address, title, message, components });
    setProblems(checked.problems ?? {});
    if (checked.page) run(() => saveStatusPageAction(checked.page, page?.slug ?? null), () => { onClose(); toast.success(page ? "Status page saved" : "Status page published"); });
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending) onClose(); }}>
      <DialogContent size="lg">
        <form onSubmit={onSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <DialogHeader title={page ? `Edit ${page.title}` : "New status page"} description="Anyone with the address can read it." />
          <DialogBody className="grid gap-5">
            <TextField id={`${base}-title`} label="Title" value={title} onChange={(e) => setTitle(e.target.value)} error={problems.title} placeholder="Acme" autoFocus={page === null} />
            <TextField id={`${base}-slug`} label="Address" value={address} onChange={(e) => setSlug(e.target.value)} error={problems.slug} hint={`${origin}${statusPath(address || "…")}`} mono />
            <fieldset className="grid gap-2" aria-describedby={problems.components ? `${base}-components-error` : undefined}>
              <legend className="mb-1 text-[13px] font-medium">Services, and the name visitors see</legend>
              <ul className="max-h-64 divide-y overflow-y-auto rounded-lg border">
                {choices.map((c) => {
                  const on = c.key in labels;
                  return (
                    <li key={c.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                      <Checkbox
                        id={`${base}-${c.key}`}
                        checked={on}
                        onCheckedChange={(next) =>
                          setLabels((all) => (next === true ? { ...all, [c.key]: c.label } : Object.fromEntries(Object.entries(all).filter(([key]) => key !== c.key))))
                        }
                      />
                      <Label htmlFor={`${base}-${c.key}`} className="min-w-0 flex-1 basis-48 truncate font-normal">
                        {c.where}
                      </Label>
                      {on && <Input value={labels[c.key]} onChange={(e) => setLabels((all) => ({ ...all, [c.key]: e.target.value }))} aria-label={`Public name of ${c.where}`} className="h-8 w-44" />}
                    </li>
                  );
                })}
              </ul>
              {problems.components && (
                <p id={`${base}-components-error`} role="alert" className="text-xs text-danger-text">
                  {problems.components}
                </p>
              )}
            </fieldset>
            <TextAreaField id={`${base}-message`} label="Message" optional rows={3} value={message} onChange={(e) => setMessage(e.target.value)} error={problems.message} hint="Shown at the top, for a planned maintenance or an incident. Plain text." />
            <ActionError error={error} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={pending}>
              {page ? "Save" : "Publish"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
