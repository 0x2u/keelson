import { ProjectOverrides } from "@/components/notifications/ProjectOverrides";
import { ServerNotificationsCard } from "@/components/notifications/ServerNotificationsCard";
import { EmptyState } from "@/components/states";
import { ICONS } from "@/lib/icons";
import type { ServerCard } from "@/lib/notifications-core";

/** The page: a card per server, then the projects that override their server's channels. */
export function NotificationsOverview({ cards }: { cards: readonly ServerCard[] }) {
  if (cards.length === 0) {
    return (
      <EmptyState icon={ICONS.server} title="No server yet" bordered>
        Notifications are set per server. Add a server first.
      </EmptyState>
    );
  }
  return (
    <div className="space-y-10">
      <section aria-labelledby="notifications-servers" className="space-y-4">
        <h2 id="notifications-servers" className="text-base font-semibold">
          Servers
        </h2>
        {cards.map((card) => (
          <ServerNotificationsCard key={card.serverId} card={card} />
        ))}
      </section>
      <section aria-labelledby="notifications-projects" className="space-y-4">
        <div className="space-y-1">
          <h2 id="notifications-projects" className="text-base font-semibold">
            Per-project overrides
          </h2>
          <p className="text-sm text-muted-foreground">A project can send its events somewhere else than its server does.</p>
        </div>
        <ProjectOverrides cards={cards} />
      </section>
    </div>
  );
}
