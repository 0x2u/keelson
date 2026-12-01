import type { Metadata } from "next";
import { CapabilitiesList } from "@/components/settings/CapabilitiesList";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/states";
import { ICONS } from "@/lib/icons";
import { loadCapabilities } from "@/lib/capabilities";

export const metadata: Metadata = { title: "Capabilities" };
export const dynamic = "force-dynamic";

export default async function CapabilitiesPage() {
  const caps = await loadCapabilities();
  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Capabilities" }]}
        title="Capabilities"
        description="Everything the model can express and what the agent runs today. The menus and forms of the dashboard are built from this list."
      />
      {caps === undefined ? (
        <div data-testid="capabilities-empty">
          <EmptyState bordered icon={ICONS.server} title="No server answers">
            The list comes from the agent of a server. It will be here as soon as one is reachable.
          </EmptyState>
        </div>
      ) : (
        <CapabilitiesList caps={caps} />
      )}
    </>
  );
}
