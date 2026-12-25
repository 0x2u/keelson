"use server";

import QRCode from "qrcode";
import { revalidatePath } from "next/cache";
import { changePassword } from "@/lib/accounts";
import { ANY_PROJECT, OWNER, passwordError, type Need, type NewPasswordErrors } from "@/lib/accounts-core";
import {
  beginTotpSetup,
  confirmTotp,
  deletePasskey,
  disableTotp,
  isLoginBlocked,
  pendingTotpSecret,
  recordLoginFailure,
  regenerateRecoveryCodes,
  revokeOtherSessions,
  revokeOwnSession,
  secondFactorEnrolled,
  TotpAlreadyEnabledError,
  totpEnabled,
} from "@/lib/auth/store";
import { record } from "@/lib/auth/record";
import { otpauthUrl } from "@/lib/auth/totp";
import { hashPassword } from "@/lib/password";
import { confirmPassword } from "@/lib/auth/confirm";
import { clientInfo, currentSession, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import { factorChange } from "@/lib/step-up-core";

/** Everything here is about the account that asks, whatever its role. */
const OWN: Need = { role: "read", project: ANY_PROJECT };

/** The outcome of a security action: an error to show, or what to show after success. */
export interface SecurityState {
  error?: string;
  ok?: boolean;
  /** Shown once, never stored in clear: only after enrolling or regenerating. */
  recoveryCodes?: string[];
}

export interface TotpSetup {
  /** The secret, for typing into an authenticator by hand. */
  secret: string;
  /** A QR code of the otpauth URL, as a data URL. */
  qr: string;
}

/** Starts or restarts authenticator enrolment. Nothing is protected until a first code is confirmed. */
export async function startTotpSetupAction(): Promise<TotpSetup | { error: string }> {
  const account = await requireSession({ ...OWN, allowSetupSession: true });
  // Adding a way to sign in is what a stolen session would do to stay: it needs the password and the code again.
  const locked = await stepUpError(factorChange("an authenticator app"), "starting authenticator setup");
  if (locked) return { error: locked };
  let secret: string;
  try {
    secret = beginTotpSetup(account.id);
  } catch (err) {
    if (err instanceof TotpAlreadyEnabledError) return { error: err.message };
    throw err;
  }
  const qr = await QRCode.toDataURL(otpauthUrl(secret, account.id === OWNER ? "operator" : account.login, "Keelson"), { margin: 1, width: 224 });
  return { secret, qr };
}

/** The enrolment in progress, so a reload shows the same QR code instead of silently replacing the secret. */
export async function pendingTotpSetupAction(): Promise<TotpSetup | null> {
  const account = await requireSession({ ...OWN, allowSetupSession: true });
  const secret = pendingTotpSecret(account.id);
  if (!secret) return null;
  return { secret, qr: await QRCode.toDataURL(otpauthUrl(secret, account.id === OWNER ? "operator" : account.login, "Keelson"), { margin: 1, width: 224 }) };
}

export async function confirmTotpAction(_prev: SecurityState, form: FormData): Promise<SecurityState> {
  const account = await requireSession({ ...OWN, allowSetupSession: true });
  const { ip } = await clientInfo();
  if (isLoginBlocked(ip)) return { error: "Too many failed attempts. Try again in a few minutes." };
  const code = form.get("code");
  const done = typeof code === "string" ? confirmTotp(account.id, code) : null;
  if (!done) {
    recordLoginFailure(ip);
    return { error: "That code is not valid. Check that your phone's clock is right and try the next code." };
  }
  await record("totp_enabled");
  revalidatePath("/settings/security");
  return { ok: true, recoveryCodes: done.recoveryCodes };
}

export async function disableTotpAction(_prev: SecurityState, form: FormData): Promise<SecurityState> {
  const account = await requireSession(OWN);
  const error = await confirmPassword(form);
  if (error) return { error };
  if (!totpEnabled(account.id)) return { error: "The authenticator is not enabled." };
  disableTotp(account.id);
  await record("totp_disabled");
  revalidatePath("/settings/security");
  return { ok: true };
}

export async function regenerateRecoveryCodesAction(_prev: SecurityState, form: FormData): Promise<SecurityState> {
  const account = await requireSession(OWN);
  const error = await confirmPassword(form);
  if (error) return { error };
  if (!secondFactorEnrolled(account.id)) return { error: "Enable an authenticator or a passkey first." };
  const recoveryCodes = regenerateRecoveryCodes(account.id);
  await record("recovery_codes_regenerated");
  revalidatePath("/settings/security");
  return { ok: true, recoveryCodes };
}

export async function deletePasskeyAction(id: string, _prev: SecurityState, form: FormData): Promise<SecurityState> {
  const account = await requireSession(OWN);
  const error = await confirmPassword(form);
  if (error) return { error };
  if (!deletePasskey(account.id, id)) return { error: "That passkey no longer exists." };
  await record("passkey_removed", id.slice(0, 8));
  revalidatePath("/settings/security");
  return { ok: true };
}

export async function revokeSessionAction(id: string): Promise<void> {
  const account = await requireSession(OWN);
  if (revokeOwnSession(account.id, id)) await record("session_revoked", id.slice(0, 8));
  revalidatePath("/settings/security");
}

export async function revokeOtherSessionsAction(): Promise<void> {
  const account = await requireSession(OWN);
  const keep = (await currentSession())?.id ?? null;
  const n = revokeOtherSessions(account.id, keep);
  await record("sessions_revoked", `${n} other session(s)`);
  revalidatePath("/settings/security");
}

export interface PasswordState extends NewPasswordErrors {
  ok?: boolean;
  /** About the current password. */
  current?: string;
}

/** A new password for one's own account; the owner's is kept by the host (docs/security.md). Every other session of the account ends. */
export async function changePasswordAction(form: FormData): Promise<PasswordState> {
  const account = await requireSession(OWN);
  if (account.id === OWNER) return { current: "The owner's password is changed from the server." };
  const text = (name: string): string => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const problem = passwordError(text("new"), text("confirm"));
  if (problem) return problem;
  const refused = await confirmPassword(form);
  if (refused) return { current: refused };
  const session = await currentSession();
  if (!session || !changePassword(account.id, hashPassword(text("new")), session.id)) return { current: "Your session has ended. Sign in again." };
  await record("password_changed");
  revalidatePath("/settings/security");
  return { ok: true };
}
