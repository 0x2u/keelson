import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";
import { WelcomeForm } from "@/components/auth/WelcomeForm";

export const metadata: Metadata = { title: "Choose your password", referrer: "no-referrer" };

/** Where the link of a new account leads. The page says nothing of the account: only the action, with the link's token, knows it. */
export default function WelcomePage() {
  return (
    <AuthShell title="Choose your password" description="You then sign in with it and the username you were given.">
      <WelcomeForm />
    </AuthShell>
  );
}
