"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deletePreviewAction, putPreviewAction } from "@/app/preview-actions";
import { ActionError, ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { DeployFields, initialDeploy, type DeployValue } from "@/components/projects/DeployFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { SelectField, TextField } from "@/components/ui/form";
import type { DeployRequest } from "@/contract/types";
import type { PreviewTemplate } from "@/lib/project-view-core";
import { deployBodyOf, deployInputError } from "@/lib/service-view-core";

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Creates a preview (the environment a template generates for a pull request) and deploys the versions named into it. */
export function CreatePreviewButton({ serverId, project, templates, canDeploy }: { serverId: string; project: string; templates: PreviewTemplate[]; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("pr-");
  const [template, setTemplate] = useState(templates[0]?.name ?? "");
  const [values, setValues] = useState<Record<string, DeployValue>>({});
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const current = templates.find((t) => t.name === template);

  const filled = (current?.services ?? []).filter((s) => (values[s.name]?.value ?? "").trim() !== "");
  const nameError = NAME.test(name) ? undefined : "A preview's name has lowercase letters, digits and dashes (pr-42).";
  const valueError = filled.map((s) => deployInputError(values[s.name].mode, values[s.name].value)).find((e) => e !== undefined);
  const missing = filled.length === 0 ? "Name a version for at least one service." : undefined;

  function submit() {
    setTried(true);
    if (nameError || valueError || missing || !current) return;
    const services: Record<string, DeployRequest> = Object.fromEntries(filled.map((s) => [s.name, deployBodyOf(values[s.name].mode, values[s.name].value)]));
    op.run(
      () => putPreviewAction(serverId, project, name, services, templates.length > 1 ? template : undefined),
      (r) => {
        toast.success(r.created ? `Preview ${name} created` : `Preview ${name} updated`, { description: `${r.deployments.length} deployment${r.deployments.length === 1 ? "" : "s"} started` });
        setOpen(false);
      },
    );
  }

  if (templates.length === 0) return null;
  return (
    <>
      <GatedButton needs="deploy" canDeploy={canDeploy} variant="primary" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon /> New preview
      </GatedButton>
      <Dialog open={open} onOpenChange={(next) => !op.pending && setOpen(next)}>
        <DialogContent>
          <form
            noValidate
            className="flex min-h-0 flex-col"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader title="New preview" description={`A copy of ${project} made from a template, with the versions you name. It is removed when it expires.`} />
            <DialogBody className="space-y-5">
              <TextField id="preview-name" label="Name" mono value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" error={tried ? nameError : undefined} hint="Usually the pull request: pr-42." />
              {templates.length > 1 && (
                <SelectField id="preview-template" label="Template" value={template} onValueChange={setTemplate} options={templates.map((t) => ({ value: t.name, label: t.name, hint: t.per === "pull_request" ? "per pull request" : t.per }))} />
              )}
              {(current?.services ?? []).length === 0 ? (
                <p className="text-[13px] text-muted">The environment this template copies has no service to deploy into a preview.</p>
              ) : (
                <fieldset className="space-y-4">
                  <legend className="mb-1 text-xs font-medium text-faint">Versions (leave a service empty to skip it)</legend>
                  {(current?.services ?? []).map((s) => (
                    <DeployFields key={`${template}-${s.name}`} id={`preview-${s.name}`} kind={s.kind} label={s.name} state={values[s.name] ?? initialDeploy(s.kind)} onChange={(v) => setValues((all) => ({ ...all, [s.name]: v }))} showError={tried} />
                  ))}
                </fieldset>
              )}
              {tried && missing && <p className="text-[13px] font-medium text-danger-text">{missing}</p>}
              <ActionError error={op.error} />
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={op.pending}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={op.pending}>
                Create preview
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Takes a preview down. The name is typed to confirm: what runs in it, and its data, go with it. */
export function DeletePreviewButton({ serverId, project, name, canDeploy }: { serverId: string; project: string; name: string; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const op = useOpAction();
  return (
    <>
      <GatedButton needs="deploy" canDeploy={canDeploy} variant="danger-ghost" size="xs" onClick={() => setOpen(true)} aria-label={`Delete the preview ${name}`}>
        <Trash2Icon /> Delete
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete the preview ${name}?`}
        description={`This stops what runs in ${name} and removes the environment. A new one can be created for the same pull request.`}
        confirmLabel="Delete preview"
        destructive
        typeToConfirm={name}
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => deletePreviewAction(serverId, project, name),
            () => {
              toast.success(`Preview ${name} deleted`);
              setOpen(false);
            },
          )
        }
      />
    </>
  );
}
