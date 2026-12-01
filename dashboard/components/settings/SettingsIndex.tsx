import Link from "next/link";
import { ChevronRightIcon } from "lucide-react";
import { ICONS } from "@/lib/icons";
import type { ReactNode } from "react";
import { StatusDot } from "@/components/status";
import { INLINE_LINK, InlineLink, PageSection, TableCard } from "@/components/layout";
import { EmptyState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { notificationStatus, type NotificationState, type SettingsCard, type SettingsStatus } from "@/lib/settings-core";

export interface ServerNotifications {
  id: string;
  name: string;
  state: NotificationState;
}

/** A status as a dot and a sentence that wraps: the sentences here can be long, and the colour is never the only carrier. */
function StatusLine({ status }: { status: SettingsStatus }) {
  return (
    <p className="flex min-w-0 items-start gap-2 text-sm">
      <StatusDot tone={status.tone} className="mt-1.5" />
      <span className="min-w-0 break-words">{status.label}</span>
    </p>
  );
}

/** One section of the settings: its name and what it is for, and where it stands. The whole row is the link. */
function SectionRow({ card }: { card: SettingsCard }) {
  return (
    <li data-card={card.id}>
      <Link
        href={card.href}
        className="group flex flex-col gap-1 px-4 py-3 outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset sm:flex-row sm:items-center sm:gap-6"
      >
        <div className="min-w-0 sm:flex-1">
          <p className="text-sm font-medium">{card.title}</p>
          <p className="text-sm text-muted-foreground">{card.description}</p>
        </div>
        <div className="min-w-0 sm:w-72 sm:shrink-0">
          <StatusLine status={card.status} />
        </div>
        <ChevronRightIcon aria-hidden className="hidden size-4 shrink-0 text-muted-foreground group-hover:text-foreground sm:block" />
      </Link>
    </li>
  );
}

/** What this dashboard is: its version, the agent it carries, and the release notes when the version is a published tag. */
export interface AboutInfo {
  version: string;
  agent: string | null;
  releaseNotes: string | null;
}

/**
 * The settings index: every section of the dashboard's own settings as a card with where it stands, then the
 * notifications of each server (they live on the server's configuration, so each links there).
 */
export function SettingsIndex({
  cards,
  notifications,
  about,
  release,
}: {
  cards: SettingsCard[];
  notifications: ServerNotifications[];
  about: AboutInfo;
  /** The latest release and the update command (it waits for GitHub, so the page wraps it in Suspense). */
  release?: ReactNode;
}) {
  return (
    <div className="space-y-8">
      <section aria-labelledby="settings-sections" className="space-y-3">
        <h2 id="settings-sections" className="sr-only">
          Sections
        </h2>
        <ul className="divide-y overflow-hidden rounded-lg border">
          {cards.map((card) => (
            <SectionRow key={card.id} card={card} />
          ))}
        </ul>
      </section>

      <PageSection id="settings-notifications" title="Notifications">
        <p className="text-sm text-muted-foreground">Where each server reports deployments, services going down and failing jobs. Set per server.</p>
        {notifications.length === 0 ? (
          <div data-testid="notifications-empty">
            <EmptyState
              bordered
              compact
              icon={ICONS.notification}
              title="No servers yet"
              action={
                <Button asChild size="sm">
                  <Link href="/servers/new">Add a server</Link>
                </Button>
              }
            >
              Notifications are configured on each server once it is added.
            </EmptyState>
          </div>
        ) : (
          <TableCard>
            <ul className="divide-y" data-testid="notifications">
              {notifications.map((s) => (
                <li key={s.id} className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4" data-server={s.id}>
                  <InlineLink href="/settings/notifications" className="text-sm">
                    {s.name}
                  </InlineLink>
                  <StatusLine status={notificationStatus(s.state)} />
                </li>
              ))}
            </ul>
          </TableCard>
        )}
      </PageSection>

      <PageSection id="settings-about" title="About">
        <dl className="grid gap-1 text-sm" data-testid="about">
          <div className="flex gap-2">
            <dt className="text-muted-foreground">Keelson</dt>
            <dd className="font-mono">
              {about.version}
              {about.releaseNotes && (
                <>
                  {" · "}
                  <a href={about.releaseNotes} target="_blank" rel="noreferrer noopener" className={`${INLINE_LINK} font-sans`}>
                    Release notes
                  </a>
                </>
              )}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="text-muted-foreground">Agent it installs on servers</dt>
            <dd className="font-mono">{about.agent ?? "none"}</dd>
          </div>
        </dl>
        {release}
      </PageSection>
    </div>
  );
}
