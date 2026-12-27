"use client";

import { toast } from "sonner";
import { sendBackupsAction } from "@/app/offsite-actions";
import { toastActionError } from "@/components/kit/actions";

/** Also sends the backups that stay on a server to a bucket it holds, and says how it went. */
export async function sendBackups(server: { id: string; name: string }, connection: string): Promise<void> {
  const r = await sendBackupsAction(server.id, connection).catch(() => null);
  if (!r?.ok) return toastActionError(`The backups of ${server.name} stay on it`, r?.error ?? "The request failed before the dashboard answered.");
  const { databases, failed } = r.value;
  if (failed.length > 0) toast.warning(`Some backups of ${server.name} stay on it`, { description: failed.join(". "), duration: Infinity });
  else if (databases > 0) toast.success(`${databases === 1 ? "One database" : `${databases} databases`} of ${server.name}: backups also go to ${connection}`, { description: "From the next one. Back up now to send one at once." });
}
