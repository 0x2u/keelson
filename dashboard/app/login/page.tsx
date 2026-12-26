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
import { askedPage, signedIn } from "@/lib/session";
import { redirectUri, ssoConfig } from "@/lib/sso";
import { SSO_PROBLEMS, isSsoProblem } from "@/lib/sso-core";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Nobody can sign in before there is a password: the proxy already sends every page to the setup; this keeps the page honest.
  if (setupRequired()) redirect("/setup");
  // A signed cookie is not enough: the session may have been revoked or expired. Only a live one skips the form.
  if (await signedIn()) redirect(await askedPage());
  const showPasskey = passkeysAvailable() && anyPasskey();
  const { reason, user, sso: problem } = await searchParams;
  const provider = redirectUri() ? ssoConfig() : null;
  // With everyone else at the provider, the password asked for is the owner's.
  const named = hasMembers() && !provider?.only;
  return (
    <AuthShell
      title="Sign in"
      description={provider?.only ? `Use your ${provider.name} account.` : named ? "Enter your username and password." : "Enter the admin password."}
      footer={
        <>
          Lost the password?{" "}
          <a href={LOST_PASSWORD_DOCS_URL} target="_blank" rel="noreferrer" className="font-medium text-fg underline-offset-4 hover:underline">
            It is reset from the server
          </a>
          {named ? ", or by an admin for another account." : "."}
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
      {isSsoProblem(problem) && (
        <Callout tone="warning" title="You are not signed in" className="mb-6">
          {SSO_PROBLEMS[problem]}
        </Callout>
      )}
      <LoginForm sso={provider && { name: provider.name, only: provider.only }} showPasskey={showPasskey} user={typeof user === "string" ? user.slice(0, 40) : ""} named={named} />
    </AuthShell>
  );
}
