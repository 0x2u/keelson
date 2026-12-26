"use server";

import { revalidatePath } from "next/cache";
import { confirmPassword } from "@/lib/auth/confirm";
import { record } from "@/lib/auth/record";
import { secureCookies } from "@/lib/env";
import { currentSession, requireSession } from "@/lib/session";
import { SsoError, discover, redirectUri, removeSso, saveSso, ssoConfig } from "@/lib/sso";
import { checkSso, type SsoErrors, type SsoInput } from "@/lib/sso-core";

export interface SsoState {
  error?: string;
  /** About the admin's own password. */
  password?: string;
  errors?: SsoErrors;
  ok?: boolean;
}

const PAGE = "/settings/accounts";

async function confirm(password: string): Promise<string | null> {
  const form = new FormData();
  form.set("password", password);
  return confirmPassword(form);
}

/** Sets the identity provider, once it has described itself: a wrong address is said here, not to the first person who signs in. */
export async function saveSsoAction(input: SsoInput, password: string): Promise<SsoState> {
  await requireSession();
  const before = ssoConfig();
  const plainHttp = !secureCookies();
  const checked = checkSso(input, before !== null, plainHttp);
  if (!checked.ok) return { errors: checked.errors };
  if (!redirectUri()) return { error: "The dashboard does not know its own https address: set KEELSON_PUBLIC_URL first." };
  const { value } = checked;
  // A stored secret belongs to the provider it was given for: it is not sent to another.
  if (before && value.clientSecret === null && (before.issuer !== value.issuer || before.clientId !== value.clientId)) return { errors: { clientSecret: "Enter the secret of this client" } };
  const refused = await confirm(password);
  if (refused) return { password: refused };
  try {
    value.issuer = (await discover(value.issuer)).issuer;
  } catch (err) {
    if (err instanceof SsoError) return { errors: { issuer: err.message } };
    throw err;
  }
  saveSso(value, (await currentSession())?.id ?? null);
  await record("sso_saved", `${value.name} (${value.issuer})${value.only ? ", the only way in for accounts" : ""}${value.trustEmail ? ", unverified addresses accepted" : ""}`);
  revalidatePath(PAGE);
  return { ok: true };
}

export async function removeSsoAction(password: string): Promise<SsoState> {
  await requireSession();
  const refused = await confirm(password);
  if (refused) return { password: refused };
  const before = ssoConfig();
  removeSso((await currentSession())?.id ?? null);
  await record("sso_removed", before?.name);
  revalidatePath(PAGE);
  return { ok: true };
}
