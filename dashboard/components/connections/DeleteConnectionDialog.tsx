"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteConnectionAction } from "@/app/connections-actions";
import { reportOutcome } from "@/components/connections/report";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { connectionRef, usersSentence, type ConnectionRow } from "@/lib/connections-core";

/**
 * Deletes a connection from the library and from every server it is on. While anything uses it (a service, a channel, a backup
 * destination, on any server) it cannot be deleted: the dialog lists the users and offers no confirmation.
 */
export function DeleteConnectionDialog({ row, onClose }: { row: ConnectionRow; onClose: () => void }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = connectionRef(row.type, row.name);
  const used = row.usedBy.length > 0;

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      const r = await deleteConnectionAction({ type: row.type, name: row.name });
      if (r.ok) {
        reportOutcome(`Deleted ${ref}`, r.value);
        router.refresh();
        onClose();
      } else {
        setError(r.error);
      }
    } catch {
      setError("The request failed before the dashboard answered. Check the connection and try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={used ? `${ref} is in use` : `Delete ${ref}?`}
      description={
        used
          ? `It is used by ${usersSentence(row.usedBy)}. Stop using it there first, then delete it.`
          : `This removes ${ref} from the library${row.assigned.length > 0 ? " and from every server that holds it" : ""}. Its secrets are deleted and cannot be recovered.`
      }
      confirmLabel={used ? "Close" : "Delete connection"}
      destructive={!used}
      {...(used ? {} : { typeToConfirm: row.name })}
      pending={pending}
      error={error}
      onConfirm={used ? onClose : () => void confirm()}
    />
  );
}
