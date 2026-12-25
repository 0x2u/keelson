"use server";

import { putAside, putBack } from "@/lib/attention";
import { ASIDE_LABELS, isAsideFor, type AsideFor } from "@/lib/attention-aside-core";
import { record } from "@/lib/auth/record";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";

// Putting an item of "Needs attention" aside, and back. The browser only names the item: how bad it is and since when is read
// from the fleet here. Nothing on a server changes and the agents' alerts go on, so neither needs the unlock; both are audited.

const MAX_ID = 400;
const valid = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= MAX_ID;

export async function putAsideAction(id: string, how: AsideFor): Promise<ActionOutcome<null>> {
  await requireSession();
  if (!valid(id) || !isAsideFor(how)) return refusal("Not an item that can be put aside.", "invalid");
  const message = putAside(id, how, await fleetSnapshots(), Date.now());
  if (message === null) return refusal("This is over already: there is nothing to put aside.", "not_found");
  await record("attention_aside", `${message} (${ASIDE_LABELS[how].toLowerCase()})`);
  return { ok: true, value: null };
}

export async function putBackAction(id: string): Promise<ActionOutcome<null>> {
  await requireSession();
  if (!valid(id)) return refusal("Not an item that was put aside.", "invalid");
  if (putBack(id)) await record("attention_back", id);
  return { ok: true, value: null };
}
