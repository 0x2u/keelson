"use server";

import { dismiss, markAllRead, markRead } from "@/lib/inbox";
import { requireSession } from "@/lib/session";

// The writes of the notifications bell: thin wrappers over lib/inbox. They only move what this operator has read, so they
// need the session and neither the unlock nor an audit entry (nothing on a server or in the configuration changes).

const MAX_ID = 400;
const valid = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= MAX_ID;

export async function markAllReadAction(): Promise<void> {
  await requireSession();
  await markAllRead();
}

export async function markReadAction(id: string): Promise<void> {
  await requireSession();
  if (valid(id)) markRead(id);
}

export async function dismissAction(id: string): Promise<void> {
  await requireSession();
  if (valid(id)) dismiss(id);
}
