"use client";

import { Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { deleteProjectAction } from "@/app/project-config-actions";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { ChoiceCards } from "@/components/ui/form";
import type { VolumePolicy } from "@/contract/types";

/** Deletes the project: its services stop and leave the server, its file is removed. What happens to its volumes is chosen, never assumed. */
export function DeleteProjectButton({ serverId, project, volumes, canDeploy }: { serverId: string; project: string; volumes: string[]; canDeploy: boolean }) {
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<VolumePolicy>("keep");
  const router = useRouter();
  const op = useOpAction();
  return (
    <>
      <GatedButton canDeploy={canDeploy} variant="danger" size="sm" onClick={() => setOpen(true)}>
        <Trash2Icon />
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
              if (r.volumes_left?.length) toast.warning(`${project} deleted, not all its volumes`, { description: `Still on the server: ${r.volumes_left.join(", ")}` });
              else toast.success(`${project} deleted`, { description: `${r.stopped.length} service${r.stopped.length === 1 ? "" : "s"} stopped` });
              router.push("/projects");
            },
          )
        }
      >
        {volumes.length > 0 && (
          <div className="grid gap-2">
            <p className="text-[13px] font-medium text-fg">
              Its volumes: <span className="font-mono text-xs font-normal text-muted">{volumes.join(", ")}</span>
            </p>
            <ChoiceCards
              label="What happens to its volumes"
              value={policy}
              onChange={setPolicy}
              options={[
                { value: "keep", title: "Keep them", description: "The data stays on the server and a new project can use it." },
                { value: "delete", title: "Delete them", description: "The data is lost." },
              ]}
            />
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}
