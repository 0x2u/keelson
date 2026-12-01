"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { deleteProjectAction } from "@/app/project-config-actions";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { GatedButton } from "@/components/GatedButton";
import { useOpAction } from "@/components/useOpAction";
import type { VolumePolicy } from "@/contract/types";

/** Deletes the project: its services stop and leave the server, its file is removed. What happens to its volumes is chosen, never assumed. */
export function DeleteProjectButton({ serverId, project, volumes, canDeploy }: { serverId: string; project: string; volumes: string[]; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<VolumePolicy>("keep");
  const router = useRouter();
  const op = useOpAction();
  return (
    <>
      <GatedButton canDeploy={canDeploy} variant="outline" onClick={() => setOpen(true)}>
        Delete project
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${project}?`}
        description={`Every service of ${project} stops and is removed from this server, in every environment, and its file is deleted. Nothing is redeployed from here: it can only be brought back by creating the project again.`}
        confirmLabel="Delete project"
        destructive
        typeToConfirm={project}
        pending={op.pending}
        error={op.error}
        onConfirm={() =>
          op.run(
            () => deleteProjectAction(serverId, project, policy),
            (r) => {
              toast.success(`${project} deleted`, { description: `${r.stopped.length} service${r.stopped.length === 1 ? "" : "s"} stopped` });
              router.push("/projects");
            },
          )
        }
      >
        {volumes.length > 0 && (
          <fieldset className="space-y-2 text-sm">
            <legend className="font-medium">Its volumes ({volumes.join(", ")})</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="volumes" checked={policy === "keep"} onChange={() => setPolicy("keep")} className="mt-1" />
              <span>Keep them: the data stays on the server and a new project can use it.</span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="volumes" checked={policy === "delete"} onChange={() => setPolicy("delete")} className="mt-1" />
              <span>Delete them: the data is lost.</span>
            </label>
          </fieldset>
        )}
      </ConfirmDialog>
    </>
  );
}
