import "server-only";
import type { Account } from "@/lib/accounts-core";
import { fleetSnapshot, fleetSnapshots } from "@/lib/fleet-cache";
import type { ServerSnapshot } from "@/lib/fleet-cache-core";
import { currentAccount } from "@/lib/session";
import { visibleFleet, visibleTo } from "@/lib/visible-core";

// The fleet cache as whoever is signed in may see it. Pages and the routes the browser calls read it here; the cache itself
// (lib/fleet-cache) is for what runs without a person: the watchers, the webhook, the operations.

export interface Seen {
  account: Account;
  snapshots: ServerSnapshot[];
}

/** The account that asks and its view of every server; nothing at all when nobody is signed in. */
export async function seenFleet(): Promise<Seen | null> {
  const account = await currentAccount();
  return account && { account, snapshots: visibleFleet(account, await fleetSnapshots()) };
}

export async function visibleSnapshots(): Promise<ServerSnapshot[]> {
  return (await seenFleet())?.snapshots ?? [];
}

/** One server, or undefined for one that is not registered or holds nothing the account may see. */
export async function visibleSnapshot(id: string): Promise<ServerSnapshot | undefined> {
  const [account, snapshot] = await Promise.all([currentAccount(), fleetSnapshot(id)]);
  if (!account || !snapshot) return undefined;
  const seen = visibleTo(account, snapshot);
  return account.projects !== null && seen.projects.length === 0 ? undefined : seen;
}
