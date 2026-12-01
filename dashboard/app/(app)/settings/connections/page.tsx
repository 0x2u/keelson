import type { Metadata } from "next";
import { ConnectionsList } from "@/components/connections/ConnectionsList";
import { PageHeader } from "@/components/page-header";
import { loadConnectionsPage } from "@/lib/connections";

export const metadata: Metadata = { title: "Connections" };
export const dynamic = "force-dynamic";

export default async function ConnectionsPage() {
  const page = await loadConnectionsPage();
  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Connections" }]}
        title="Connections"
        description="The bots, webhooks, buckets, registries and accounts this dashboard and its servers talk to, added once and used wherever they are needed. Secrets are stored encrypted and sent to a server only when you assign the connection to it."
      />
      <div className="max-w-6xl">
        <ConnectionsList page={page} />
      </div>
    </>
  );
}
