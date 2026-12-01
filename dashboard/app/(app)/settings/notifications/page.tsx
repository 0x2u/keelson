import type { Metadata } from "next";
import { NotificationsOverview } from "@/components/notifications/NotificationsOverview";
import { PageHeader } from "@/components/page-header";
import { loadNotificationsPage } from "@/lib/notifications-load";

export const metadata: Metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

export default async function NotificationsSettingsPage() {
  const cards = await loadNotificationsPage();
  return (
    <>
      <PageHeader
        breadcrumbs={[{ label: "Settings", href: "/settings" }, { label: "Notifications" }]}
        title="Notifications"
        description="Where each server reports deployments, services going down and failing jobs. Channels are connections from the library; a server's file names the ones it uses."
      />
      <NotificationsOverview cards={cards} />
    </>
  );
}
