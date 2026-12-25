import type { Metadata } from "next";
import { CapabilitiesList } from "@/components/settings/CapabilitiesList";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader } from "@/components/ui/page";
import { loadCapabilities } from "@/lib/capabilities";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Capabilities" };
export const dynamic = "force-dynamic";

export default async function CapabilitiesPage() {
  await requireSession();
  const caps = await loadCapabilities();
  return (
    <>
      <PageHeader
        title="Capabilities"
        description="Everything the model can express and what the agent runs today. The menus and forms of the dashboard are built from this list."
      />
      <PageBody>
        {caps === undefined ? (
          <Card data-testid="capabilities-empty">
            <EmptyState icon={<ICONS.server />} title="No server answers" description="The list comes from the agent of a server. It will be here as soon as one is reachable." />
          </Card>
        ) : (
          <CapabilitiesList caps={caps} />
        )}
      </PageBody>
    </>
  );
}
