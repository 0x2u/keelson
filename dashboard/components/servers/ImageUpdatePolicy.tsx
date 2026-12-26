"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { setImagePolicyAction } from "@/app/image-scan-actions";
import { ConfirmDialog, GatedButton, useOpAction } from "@/components/kit/actions";
import { SelectField } from "@/components/ui/form";
import type { ImagePolicy } from "@/contract/types";
import { policyService } from "@/lib/image-updates-core";
import { IMAGE_POLICIES, type ImagePolicyName } from "@/lib/stage-edit-core";

/** Turns automatic updates on for one service, after saying how far they go. */
export function TurnOnImageUpdates({ serverId, policy, canDeploy }: { serverId: string; policy: ImagePolicy; canDeploy: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<ImagePolicyName>("patch");
  const { pending, error, run, clear } = useOpAction();
  const name = policyService(policy);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (next) clear();
        setOpen(next);
      }}
      trigger={
        <GatedButton canDeploy={canDeploy} variant="ghost" size="xs" className="relative z-10 -ml-2">
          Update {name} automatically
        </GatedButton>
      }
      title={`Update ${name} automatically?`}
      description={`The agent deploys new images of it like any deployment, and goes back if one fails. Written in ${policy.project}'s file; a time window is set in the service's settings.`}
      confirmLabel="Turn on"
      pending={pending}
      error={error}
      onConfirm={() =>
        run(
          () => setImagePolicyAction(serverId, policy.project, policy.service, level),
          () => {
            setOpen(false);
            toast.success(`${name} updates itself`);
          },
        )
      }
    >
      <SelectField id={id} label="How far" value={level} onValueChange={(v) => setLevel(v as ImagePolicyName)} options={IMAGE_POLICIES} />
    </ConfirmDialog>
  );
}
