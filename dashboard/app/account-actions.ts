"use server";

import { revalidatePath } from "next/cache";
import { TakenError, clearFactors, createAccount, deleteAccount, getAccount, issueLink, setAccountDisabled, updateAccount } from "@/lib/accounts";
import { OWNER, ROLE_LABELS, checkAccount, type Account, type AccountErrors, type AccountInput, type AccountValues } from "@/lib/accounts-core";
import { confirmPassword } from "@/lib/auth/confirm";
import { record } from "@/lib/auth/record";
import { requireSession } from "@/lib/session";
import { ssoOnlyFor } from "@/lib/sso";

// Who signs in, managed by admins from the browser and nowhere else: no API token can reach any of this. Whatever gives
// access asks for the admin's password again, as a new API token does: a stolen session must not be able to outlive itself.
// What only takes access away does not.

export interface AccountState {
  error?: string;
  /** About the admin's own password. */
  password?: string;
  errors?: AccountErrors;
  ok?: boolean;
  /** The token of the link that sets the account's password: shown once, only its hash is stored. */
  link?: { login: string; token: string };
}

const PAGE = "/settings/accounts";
const GONE = "That account no longer exists. Reload the page.";

/** What was given, for the audit log. */
const grant = (v: Pick<AccountValues, "role" | "projects">): string => `${ROLE_LABELS[v.role].toLowerCase()}, ${v.projects === null ? "all projects" : `only ${v.projects.join(", ")}`}`;

function taken(err: unknown): AccountState {
  if (err instanceof TakenError) return { errors: { [err.field]: err.message } };
  throw err;
}

/** Opens an account. Its password is set by the person it is for, with the link this answers; there is none when accounts only sign in at the identity provider. */
export async function createAccountAction(input: AccountInput, password: string): Promise<AccountState> {
  await requireSession();
  const checked = checkAccount(input);
  if (!checked.ok) return { errors: checked.errors };
  const sso = ssoOnlyFor(null);
  if (sso && checked.value.email === null) return { errors: { email: `The address this person has at ${sso.name}` } };
  const refused = await confirm(password);
  if (refused) return { password: refused };
  let account: Account;
  try {
    account = createAccount(checked.value);
  } catch (err) {
    return taken(err);
  }
  // Where the provider is the only way in there is no password to set: the address is the invitation.
  const token = ssoOnlyFor(account.id) ? null : issueLink(account.id);
  await record("account_created", `${account.login} (${grant(checked.value)})`);
  revalidatePath(PAGE);
  return token === null ? { ok: true } : { ok: true, link: { login: account.login, token } };
}

async function confirm(password: string): Promise<string | null> {
  const form = new FormData();
  form.set("password", password);
  return confirmPassword(form);
}

/** The account to act on, or why not: the owner's is not managed here, and nobody locks themselves out or raises themselves. */
async function target(id: string): Promise<{ account: Account } | { error: string }> {
  const me = await requireSession();
  if (id === OWNER) return { error: "The owner's account cannot be changed: it is the way back in." };
  if (id === me.id) return { error: "This is your own account: ask another admin." };
  const account = getAccount(id);
  return account ? { account } : { error: GONE };
}

/** Changes what an account is and may do; it holds from its next request. The username stays, the logs name it. */
export async function updateAccountAction(id: string, input: Omit<AccountInput, "login">, password: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  const checked = checkAccount({ ...input, login: found.account.login });
  if (!checked.ok) return { errors: checked.errors };
  const refused = await confirm(password);
  if (refused) return { password: refused };
  try {
    if (!updateAccount(id, checked.value)) return { error: GONE };
  } catch (err) {
    return taken(err);
  }
  await record("account_updated", `${found.account.login}: ${grant(found.account)}, now ${grant(checked.value)}`);
  revalidatePath(PAGE);
  return { ok: true };
}

export async function disableAccountAction(id: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  if (!setAccountDisabled(id, true)) return { error: GONE };
  await record("account_disabled", found.account.login);
  revalidatePath(PAGE);
  return { ok: true };
}

export async function enableAccountAction(id: string, password: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  const refused = await confirm(password);
  if (refused) return { password: refused };
  if (!setAccountDisabled(id, false)) return { error: GONE };
  await record("account_enabled", found.account.login);
  revalidatePath(PAGE);
  return { ok: true };
}

export async function deleteAccountAction(id: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  if (!deleteAccount(id)) return { error: GONE };
  await record("account_deleted", found.account.login);
  revalidatePath(PAGE);
  return { ok: true };
}

/** A new link that sets the account's password, for one that never used the first or forgot its password. The current password works until then. */
export async function issueLinkAction(id: string, password: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  if (found.account.disabledAt !== null) return { error: "Enable the account first." };
  const refused = await confirm(password);
  if (refused) return { password: refused };
  const token = issueLink(id);
  await record("account_link_created", found.account.login);
  revalidatePath(PAGE);
  return { ok: true, link: { login: found.account.login, token } };
}

/** For someone who lost their phone and their recovery codes: the account is signed out and its password is enough again. */
export async function clearFactorsAction(id: string, password: string): Promise<AccountState> {
  const found = await target(id);
  if ("error" in found) return found;
  const refused = await confirm(password);
  if (refused) return { password: refused };
  clearFactors(id);
  await record("account_factors_cleared", found.account.login);
  revalidatePath(PAGE);
  return { ok: true };
}
