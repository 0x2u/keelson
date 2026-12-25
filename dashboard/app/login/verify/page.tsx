import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { SecondFactorForm } from "@/components/auth/forms";
import { listPasskeys } from "@/lib/auth/store";
import { passkeysAvailable } from "@/lib/auth/webauthn";
import { pendingLogin } from "@/lib/session";

export const metadata: Metadata = { title: "Two-step verification" };

export default async function VerifyPage() {
  const pending = await pendingLogin();
  if (!pending) redirect("/login");
  const showPasskey = passkeysAvailable() && listPasskeys(pending.account.id).length > 0;
  return (
    <AuthShell title="Two-step verification" description="Enter the 6-digit code from your authenticator app, or one of your recovery codes.">
      <SecondFactorForm showPasskey={showPasskey} />
    </AuthShell>
  );
}
