import type { Metadata } from "next";
import { RetentionList } from "@/components/settings/RetentionList";
import { MetaItem, PageBody, PageHeader } from "@/components/ui/page";
import { loadRetentionPage } from "@/lib/retention-load";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Retention" };
export const dynamic = "force-dynamic";

export default async function RetentionPage() {
  await requireSession();
  const views = await loadRetentionPage();
  return (
    <>
      <PageHeader
        title="Retention"
        description="Nothing is kept forever. Each server decides how many deployments, and how long logs, artifacts and stats, stay: the policy in force and the room history takes, with the form that changes it in the server's file."
        meta={views.length > 0 ? <MetaItem>{views.length === 1 ? "1 server" : `${views.length} servers`}</MetaItem> : undefined}
      />
      <PageBody>
        <RetentionList views={views} />
      </PageBody>
    </>
  );
}
