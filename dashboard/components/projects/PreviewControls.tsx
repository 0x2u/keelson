"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deletePreviewAction, putPreviewAction } from "@/app/preview-actions";
import { ActionError, ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { DeployFields, type DeployValue } from "@/components/projects/DeployFields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { SelectField, TextField } from "@/components/ui/form";
import { PREVIEW_NAME_ERROR, pullRequestOf } from "@/lib/preview-name-core";
import type { PreviewTemplate } from "@/lib/project-view-core";
import { deployBodyOf, deployInputError } from "@/lib/service-view-core";

/** Creates a preview (the environment a template generates for a pull request) and deploys one version into all its services. */
export function CreatePreviewButton({ serverId, project, templates, canDeploy }: { serverId: string; project: string; templates: PreviewTemplate[]; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("pr-");
  const [template, setTemplate] = useState(templates[0]?.name ?? "");
  const [value, setValue] = useState<DeployValue>({ mode: "sha", value: "" });
  const [tried, setTried] = useState(false);
  const op = useOpAction();
  const current = templates.find((t) => t.name === template);

  const services = current?.services ?? [];
  const kind = (services.find((s) => s.kind !== "container") ?? services[0])?.kind;
  const nameError = pullRequestOf(name) === null ? PREVIEW_NAME_ERROR : undefined;

  function submit() {
    setTried(true);
    if (nameError || deployInputError(value.mode, value.value) || services.length === 0) return;
    const versions = Object.fromEntries(services.map((s) => [s.name, deployBodyOf(value.mode, value.value)]));
    op.run(
      () => putPreviewAction(serverId, project, name, versions, templates.length > 1 ? template : undefined),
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
            <DialogHeader title="New preview" description={`A copy of ${project} made from a template, with the version you name. It is removed when it expires.`} />
            <DialogBody className="space-y-5">
              <TextField id="preview-name" label="Name" mono value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" error={tried ? nameError : undefined} hint="The pull request: pr-42." />
              {templates.length > 1 && (
                <SelectField id="preview-template" label="Template" value={template} onValueChange={setTemplate} options={templates.map((t) => ({ value: t.name, label: t.name, hint: t.per === "pull_request" ? "per pull request" : t.per }))} />
              )}
              {kind === undefined ? (
                <p className="text-[13px] text-muted">This template has no service to deploy on this server.</p>
              ) : (
                <DeployFields id="preview-version" kind={kind} label={`Version of ${services.map((s) => s.name).join(", ")}`} state={value} onChange={setValue} showError={tried} />
              )}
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
