import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { ProjectOverrides } from "@/components/notifications/ProjectOverrides";
import { ServerNotificationsCard } from "@/components/notifications/ServerNotificationsCard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, Section } from "@/components/ui/page";
import type { ServerCard } from "@/lib/notifications-core";

/** The page's body: a card per server, then the projects that override their server's channels. */
export function NotificationsOverview({ cards }: { cards: readonly ServerCard[] }) {
  if (cards.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<ICONS.server />}
          title="No server yet"
          description="Notifications are set per server. Add a server first."
          actions={
            <Button asChild variant="primary">
              <Link href="/servers/new">
                <PlusIcon aria-hidden /> Add a server
              </Link>
            </Button>
          }
        />
      </Card>
    );
  }
  return (
    <PageBody>
      <Section id="notifications-servers" title="Servers" description="Each server sends its events to the channels its file names, by the rules it sets.">
        <div className="grid gap-4">
          {cards.map((card) => (
            <ServerNotificationsCard key={card.serverId} card={card} />
          ))}
        </div>
      </Section>
      <Section id="notifications-projects" title="Per-project overrides" description="A project can send its events somewhere else than its server does.">
        <ProjectOverrides cards={cards} />
      </Section>
    </PageBody>
  );
}
