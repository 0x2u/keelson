import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { SetupForm } from "@/components/setup/SetupForm";
import { SetupSteps } from "@/components/setup/SetupSteps";
import { setupRequired } from "@/lib/env";

export const metadata: Metadata = { title: "Set up Keelson" };

export default function SetupPage() {
  // The setup answers only while no admin password exists; after that this address is just another way to the sign-in.
  if (!setupRequired()) redirect("/login");
  return (
    <AuthShell
      wide
      lead={<SetupSteps current={1} />}
      title="Set up Keelson"
      description="Choose the admin password for this dashboard. The setup token proves you control the machine it runs on: it is in the container log and in the installer's output."
    >
      <SetupForm />
    </AuthShell>
  );
}
