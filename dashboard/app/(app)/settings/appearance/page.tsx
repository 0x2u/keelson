import type { Metadata } from "next";
import { cookies } from "next/headers";
import { AppearanceForm } from "@/components/settings/AppearanceForm";
import { PageHeader } from "@/components/ui/page";
import { ACCENT_COOKIE, BACKDROP_COOKIE, parseAppearance } from "@/lib/appearance-core";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Appearance" };

export default async function AppearancePage() {
  await requireSession();
  const jar = await cookies();
  return (
    <>
      <PageHeader title="Appearance" description="How the dashboard looks in this browser. It changes nothing for anyone else." />
      <AppearanceForm initial={parseAppearance(jar.get(ACCENT_COOKIE)?.value, jar.get(BACKDROP_COOKIE)?.value)} />
    </>
  );
}
