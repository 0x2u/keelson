import type { Approval, Deployment } from "@/contract/types";

// What a manual gate asks for, in words, and who may still answer it. The agent decides (it refuses a second approval by the
// same person, and one by who asked where the gate says so); this is so that the page does not offer what it would refuse.

/** What a gate asks for before a deployment starts: "an approval", "2 approvals by other people". */
export function gateWords(gate: { approvals?: number; no_self_approval?: boolean }): string {
  const n = gate.approvals ?? 1;
  const count = n === 1 ? "an approval" : `${n} approvals`;
  if (!gate.no_self_approval) return count;
  return n === 1 ? `${count} by somebody else` : `${count} by other people`;
}

/** An agent from before gates could ask for several people says nothing of them: one approval, anybody's. */
export const neededOf = (a: Approval): number => a.needed ?? 1;
export const votesOf = (a: Approval): Approval["approvals"] => a.approvals ?? [];

/** Whether the gate is about people: several of them, or somebody other than who asked. An API token is nobody in particular. */
export const wantsPeople = (a: Approval): boolean => neededOf(a) > 1 || a.self_approval === false;

/** Why `me` (the name the agent knows the account by) cannot approve, or null. */
export function approvalRefusal(d: Pick<Deployment, "actor" | "approval">, me: string): string | null {
  if (!d.approval) return null;
  if (d.approval.self_approval === false && d.actor?.toLowerCase() === me.toLowerCase()) return "You asked for this deployment: somebody else must approve it.";
  if (votesOf(d.approval).some((v) => v.by === me)) return "You have approved it: the other approvals must come from other people.";
  return null;
}
