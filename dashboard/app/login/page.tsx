import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { LoginForm } from "@/components/auth/forms";
import { Callout } from "@/components/ui/feedback";
import { hasMembers } from "@/lib/accounts";
import { anyPasskey } from "@/lib/auth/store";
import { passkeysAvailable } from "@/lib/auth/webauthn";
import { setupRequired } from "@/lib/env";
import { LOST_PASSWORD_DOCS_URL } from "@/lib/public-url-help-core";
import { signedIn } from "@/lib/session";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Nobody can sign in before there is a password: the proxy already sends every page to the setup; this keeps the page honest.
  if (setupRequired()) redirect("/setup");
  // A signed cookie is not enough: the session may have been revoked or expired. Only a live one skips the form.
  if (await signedIn()) redirect("/");
  const showPasskey = passkeysAvailable() && anyPasskey();
  const { reason, user } = await searchParams;
  return (
    <AuthShell
      title="Sign in"
      description={hasMembers() ? "Enter your username and password." : "Enter the admin password."}
      footer={
        <>
          Lost the password?{" "}
          <a href={LOST_PASSWORD_DOCS_URL} target="_blank" rel="noreferrer" className="font-medium text-fg underline-offset-4 hover:underline">
            It is reset from the server
          </a>
          {hasMembers() ? ", or by an admin for another account." : "."}
        </>
      }
    >
      {reason === "attempts" && (
        <Callout tone="warning" title="That sign-in was cancelled" className="mb-6">
          Five wrong verification codes were entered. Enter your password to start again.
        </Callout>
      )}
      {reason === "password" && (
        <Callout tone="success" title="Password set" className="mb-6">
          Sign in with it.
        </Callout>
      )}
      <LoginForm showPasskey={showPasskey} user={typeof user === "string" ? user.slice(0, 40) : ""} named={hasMembers()} />
    </AuthShell>
  );
}
