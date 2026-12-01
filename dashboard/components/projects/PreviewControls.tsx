"use client";

import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { deletePreviewAction, putPreviewAction } from "@/app/preview-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { GatedButton } from "@/components/GatedButton";
import { DeployFields, initialDeploy, type DeployValue } from "@/components/projects/DeployFields";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useOpAction } from "@/components/useOpAction";
import { StepUpAction } from "@/components/unlock";
import type { DeployRequest } from "@/contract/types";
import { deployBodyOf, deployInputError } from "@/lib/service-view-core";
import type { PreviewTemplate } from "@/lib/project-view-core";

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
      <GatedButton canDeploy={canDeploy} variant="outline" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon /> New preview
      </GatedButton>
      <Dialog open={open} onOpenChange={(next) => !op.pending && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New preview</DialogTitle>
            <DialogDescription>A preview is a copy of {project} made from a template, with the versions you name. It is removed when it expires.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="preview-name">Name</Label>
              <Input id="preview-name" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={tried && nameError !== undefined} className="font-mono" />
              {tried && nameError && <p className="text-sm text-destructive">{nameError}</p>}
            </div>
            {templates.length > 1 && (
              <div className="space-y-2">
                <Label htmlFor="preview-template">Template</Label>
                <select id="preview-template" value={template} onChange={(e) => setTemplate(e.target.value)} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                  {templates.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {(current?.services ?? []).map((s) => (
              <DeployFields key={`${template}-${s.name}`} id={`preview-${s.name}`} kind={s.kind} label={s.name} state={values[s.name] ?? initialDeploy(s.kind)} onChange={(v) => setValues((all) => ({ ...all, [s.name]: v }))} showError={tried} />
            ))}
            {tried && missing && <p className="text-sm text-destructive">{missing}</p>}
            {op.error && (
              <Notice title="The preview was not created">
                {op.error}
                <StepUpAction error={op.error} />
              </Notice>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={op.pending}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={op.pending}>
              {op.pending ? "Creating…" : "Create preview"}
            </Button>
          </DialogFooter>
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
      <GatedButton canDeploy={canDeploy} variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label={`Delete the preview ${name}`}>
        Delete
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
