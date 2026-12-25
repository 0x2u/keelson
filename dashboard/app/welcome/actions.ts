"use server";

import { redirect } from "next/navigation";
import { accountOfLink, setPasswordByLink } from "@/lib/accounts";
import { passwordError, type NewPasswordErrors } from "@/lib/accounts-core";
import { audit, isLoginBlocked, recordLoginFailure } from "@/lib/auth/store";
import { hashPassword } from "@/lib/password";
import { clientInfo, destroySession } from "@/lib/session";

export interface WelcomeState extends NewPasswordErrors {
  /** The link itself does not work. */
  error?: string;
}

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

const DEAD = "This link does not work any more: it was used, replaced or is more than three days old. Ask an admin for a new one.";

/** Sets the password of the account a link is for. The link is the check; it is spent with the password, and the person then signs in as usual. */
export async function setPasswordAction(_prev: WelcomeState, form: FormData): Promise<WelcomeState> {
  const { ip } = await clientInfo();
  if (isLoginBlocked(ip)) return { error: "Too many failed attempts. Try again in a few minutes." };
  const token = text(form, "token");
  if (!/^[\w-]{43}$/.test(token) || !accountOfLink(token)) {
    recordLoginFailure(ip);
    audit("account_link_refused", undefined, ip);
    return { error: DEAD };
  }
  const problem = passwordError(text(form, "password"), text(form, "confirm"));
  if (problem) return problem;
  const account = setPasswordByLink(token, hashPassword(text(form, "password")));
  if (!account) return { error: DEAD };
  audit("account_password_set", undefined, ip, account.login);
  // Whoever was signed in to this browser, an admin trying the link, is not who signs in next.
  await destroySession();
  redirect(`/login?reason=password&user=${encodeURIComponent(account.login)}`);
}
