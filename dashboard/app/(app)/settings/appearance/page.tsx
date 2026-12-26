import type { Metadata } from "next";
import { AppearanceForm } from "@/components/settings/AppearanceForm";
import { PageHeader } from "@/components/ui/page";
import { ANY_PROJECT } from "@/lib/accounts-core";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Appearance" };

export default async function AppearancePage() {
  await requireSession({ role: "read", project: ANY_PROJECT });
  return (
    <>
      <PageHeader title="Appearance" description="How the dashboard looks in this browser. It changes nothing for anyone else." />
      <AppearanceForm />
    </>
  );
}
