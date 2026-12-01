"use client";

import { toast } from "sonner";
import { outcomeMessage } from "@/lib/connection-outcome-core";

/** Tells the operator what an operation on a connection did, as a success or, when a server did not take it, as a warning that names it. */
export function reportOutcome(verb: string, outcome: Parameters<typeof outcomeMessage>[1]): void {
  const m = outcomeMessage(verb, outcome);
  (m.tone === "success" ? toast.success : toast.warning)(m.title, m.description ? { description: m.description } : undefined);
}
