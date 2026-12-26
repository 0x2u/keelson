"use server";

import { ANY_PROJECT, type Need } from "@/lib/accounts-core";
import { dismiss, markAllRead, markRead } from "@/lib/inbox";
import { requireSession } from "@/lib/session";

// The writes of the notifications bell: thin wrappers over lib/inbox. They only move what this account has read, so they
// need the session and neither the unlock nor an audit entry (nothing on a server or in the configuration changes).

/** Each account has its own bell. */
const OWN: Need = { role: "read", project: ANY_PROJECT };

const MAX_ID = 400;
const valid = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= MAX_ID;

export async function markAllReadAction(): Promise<void> {
  const account = await requireSession(OWN);
  await markAllRead(account);
}

export async function markReadAction(id: string): Promise<void> {
  const account = await requireSession(OWN);
  if (valid(id)) markRead(account, id);
}

export async function dismissAction(id: string): Promise<void> {
  const account = await requireSession(OWN);
  if (valid(id)) dismiss(account, id);
}
