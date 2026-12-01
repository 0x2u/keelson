import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { RetentionList } from "@/components/settings/RetentionList";
import { loadRetentionPage } from "@/lib/retention-load";

export const metadata: Metadata = { title: "Retention" };
export const dynamic = "force-dynamic";

export default async function RetentionPage() {
  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Retention" }]}
        title="Retention"
        description="Nothing is kept forever. Each server decides how many deployments, and how long logs, artifacts and stats, stay: the policy in force and the room history takes, with the form that changes it in the server's file."
      />
      <RetentionList views={await loadRetentionPage()} />
    </>
  );
}
