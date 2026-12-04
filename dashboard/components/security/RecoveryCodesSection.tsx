"use client";

import { RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { regenerateRecoveryCodesAction } from "@/app/auth-actions";
import { PasswordConfirmDialog } from "@/components/security/PasswordConfirmDialog";
import { RecoveryCodesDialog } from "@/components/security/RecoveryCodesDialog";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";

export const RECOVERY_CODES_TOTAL = 10;
const LOW_AT = 3;

export function RecoveryCodesSection({ left }: { left: number }) {
  const [codes, setCodes] = useState<string[] | null>(null);
  const low = left <= LOW_AT;

  return (
    <Card data-factor="recovery" data-left={left}>
      <CardHeader
        title="Recovery codes"
        description="One-time codes that let you sign in when your authenticator and passkeys are out of reach."
        actions={<StatusBadge view={{ tone: left === 0 ? "danger" : low ? "warning" : "success", label: `${left} of ${RECOVERY_CODES_TOTAL} left` }} />}
      />
      <CardBody className="grid gap-4 border-t pt-4">
        {low && (
          <Callout tone={left === 0 ? "danger" : "warning"} title={left === 0 ? "No recovery codes left" : "Recovery codes are running low"}>
            {left === 0 ? "If you lose access to your authenticator and passkeys you will be locked out. Generate new codes now." : "Generate new codes before you run out."}
          </Callout>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1" role="img" aria-label={`${left} of ${RECOVERY_CODES_TOTAL} recovery codes left`}>
            {Array.from({ length: RECOVERY_CODES_TOTAL }, (_, i) => (
              <span key={i} className={cn("h-3 w-2 rounded-[3px]", i < left ? (low ? "bg-warning" : "bg-success") : "bg-sunken shadow-[inset_0_0_0_1px_var(--line-strong)]")} />
            ))}
          </div>
          <PasswordConfirmDialog
            title="Generate new recovery codes"
            description="This replaces every recovery code you have now: the old ones stop working immediately. The new codes are shown once."
            confirmLabel="Generate new codes"
            successMessage="Generated new recovery codes"
            action={regenerateRecoveryCodesAction}
            onSuccess={(state) => setCodes(state.recoveryCodes ?? null)}
            trigger={
              <Button variant={left === 0 ? "primary" : "secondary"} size="sm">
                <RefreshCwIcon /> Generate new codes
              </Button>
            }
          />
        </div>
      </CardBody>
      <RecoveryCodesDialog codes={codes} onDone={() => setCodes(null)} />
    </Card>
  );
}
