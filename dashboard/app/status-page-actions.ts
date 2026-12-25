"use server";

import { revalidatePath } from "next/cache";
import { refKey } from "@/lib/agent-core";
import { record } from "@/lib/auth/record";
import { refusal, type ActionOutcome } from "@/lib/ops/outcome";
import { requireSession } from "@/lib/session";
import { checkStatusPage, statusPath, type StatusComponent, type StatusPage } from "@/lib/status-page-core";
import { deleteStatusPage, getStatusPage, saveStatusPage } from "@/lib/status-pages";
import { stepUpError } from "@/lib/step-up";
import * as stepUp from "@/lib/step-up-core";

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The browser's page, with every field of the type it says. */
function inputOf(v: StatusPage): StatusPage {
  const components = Array.isArray(v?.components) ? v.components : [];
  return {
    slug: text(v?.slug),
    title: text(v?.title),
    message: text(v?.message),
    components: components.map((c: StatusComponent) => ({ server: text(c?.server), project: text(c?.project), service: text(c?.service), env: text(c?.env), label: text(c?.label) })),
  };
}

/** Creates a page, or saves the one at `previous`. */
export async function saveStatusPageAction(input: StatusPage, previous: string | null): Promise<ActionOutcome<null>> {
  await requireSession();
  const checked = checkStatusPage(inputOf(input));
  if (checked.problems) return refusal(Object.values(checked.problems)[0], "invalid");
  const { page } = checked;
  const before = typeof previous === "string" ? getStatusPage(previous) : undefined;
  if (previous !== null && !before) return refusal("This page was deleted meanwhile. Reload.", "not_found");
  const locked = await stepUpError(stepUp.statusPageChange(), "a public status page");
  if (locked) return refusal(locked);
  if (!saveStatusPage(page, before?.slug ?? null, Date.now())) return refusal("Another page has this address.", "conflict");
  await record("status_page_saved", `${statusPath(page.slug)}: ${page.components.map(refKey).join(", ")}`);
  revalidatePath("/settings/status-pages");
  return { ok: true, value: null };
}

/** Takes a page off. It makes less public, so it needs no unlock. */
export async function deleteStatusPageAction(slug: string): Promise<ActionOutcome<null>> {
  await requireSession();
  if (typeof slug !== "string" || !deleteStatusPage(slug)) return refusal("There is no such page any more.", "not_found");
  await record("status_page_deleted", statusPath(slug));
  revalidatePath("/settings/status-pages");
  return { ok: true, value: null };
}
