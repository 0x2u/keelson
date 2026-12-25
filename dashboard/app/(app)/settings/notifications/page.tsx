import type { Metadata } from "next";
import Link from "next/link";
import { LiveRefresh } from "@/components/kit/live";
import { NotificationsOverview } from "@/components/notifications/NotificationsOverview";
import { StatusDot } from "@/components/ui/badge";
import { MetaItem, PageHeader } from "@/components/ui/page";
import { loadNotificationsPage } from "@/lib/notifications-load";
import { needsAssignment } from "@/lib/notifications-core";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Notifications" };
export const dynamic = "force-dynamic";

export default async function NotificationsSettingsPage() {
  await requireSession();
  const cards = await loadNotificationsPage();
  const channels = new Set(cards.flatMap((c) => c.channels.map((ch) => ch.ref))).size;
  const look = cards.filter((c) => c.reach !== "up" || c.channels.some(needsAssignment) || c.overrides.some((o) => o.channels.some(needsAssignment))).length;
  return (
    <>
      {/* The channels a server holds, its file and its projects come from its snapshot: a change on the server shows here. */}
      <LiveRefresh slices={["status", "info", "projects", "connections"]} />
      <PageHeader
        title="Notifications"
        description="Where each server reports deployments, services going down and failing jobs. Channels are connections from the library; a server's file names the ones it uses."
        meta={
          cards.length > 0 ? (
            <>
              <MetaItem>
                <span className="tabular">{cards.length}</span> {cards.length === 1 ? "server" : "servers"}
              </MetaItem>
              <MetaItem>
                <span className="tabular">{channels}</span> {channels === 1 ? "channel" : "channels"} in use
              </MetaItem>
              {look > 0 && (
                <span className="inline-flex items-center gap-1.5 text-warning-text">
                  <StatusDot tone="warning" />
                  <span className="tabular">{look}</span> {look === 1 ? "server needs" : "servers need"} a look
                </span>
              )}
              <MetaItem>
                <Link href="/settings/connections" className="hover:text-fg hover:underline">
                  Connection library
                </Link>
              </MetaItem>
            </>
          ) : undefined
        }
      />
      <NotificationsOverview cards={cards} />
    </>
  );
}
