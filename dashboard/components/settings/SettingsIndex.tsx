import { ExternalLinkIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardList, CardRow } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import { RowLink } from "@/components/ui/table";
import { notificationStatus, type NotificationState, type SettingsCard, type SettingsStatus } from "@/lib/settings-core";
import { cn } from "@/lib/utils";

export interface ServerNotifications {
  id: string;
  name: string;
  state: NotificationState;
}

/** What this dashboard is: its version, the agent it carries, and the release notes when the version is a published tag. */
export interface AboutInfo {
  version: string;
  agent: string | null;
  releaseNotes: string | null;
}

/** A status as a dot and a sentence that wraps: the sentences here can be long, and the colour is never the only carrier. */
function StatusLine({ status, className }: { status: SettingsStatus; className?: string }) {
  return (
    <p className={cn("flex min-w-0 items-start gap-2 text-[13px]", className)}>
      <StatusDot tone={status.tone} className="mt-1.5" />
      <span className={cn("min-w-0 break-words", status.tone === "muted" ? "text-muted" : "text-fg")}>{status.label}</span>
    </p>
  );
}

/** One section of the settings: its name, what it is for, and where it stands. The whole card is the link. */
function SectionCard({ card }: { card: SettingsCard }) {
  return (
    <li data-card={card.id} className="flex">
      <Card interactive className="group flex w-full flex-col p-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <RowLink href={card.href} className="text-[15px]">
              {card.title}
            </RowLink>
            <p className="mt-1 text-[13px] leading-5 text-muted">{card.description}</p>
          </div>
        </div>
        <div className="mt-auto pt-4">
          <StatusLine status={card.status} className="border-t pt-3" />
        </div>
      </Card>
    </li>
  );
}

/**
 * The settings overview: every section of the dashboard's own settings as a card with where it stands, then the
 * notifications of each server (they live on the server's file, so each links to Notifications), then About.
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
  /** The latest release and the update (it waits for GitHub, so the page wraps it in Suspense). */
  release?: ReactNode;
}) {
  return (
    <>
      <Section id="settings-sections" title="Sections">
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((card) => (
            <SectionCard key={card.id} card={card} />
          ))}
        </ul>
      </Section>

      <Section
        id="settings-notifications"
        title="Notifications"
        description="Where each server reports deployments, services going down and failing jobs. Set per server."
        actions={
          notifications.length > 0 ? (
            <Button asChild size="sm">
              <Link href="/settings/notifications">
                <ICONS.notification /> Open notifications
              </Link>
            </Button>
          ) : undefined
        }
      >
        {notifications.length === 0 ? (
          <Card data-testid="notifications-empty">
            <EmptyState
              icon={<ICONS.notification />}
              title="No servers yet"
              description="Notifications are configured on each server once it is added."
              actions={
                <Button asChild variant="primary" size="sm">
                  <Link href="/servers/new">
                    <PlusIcon /> Add a server
                  </Link>
                </Button>
              }
            />
          </Card>
        ) : (
          <Card>
            <CardList data-testid="notifications" className="border-t-0">
              {notifications.map((s) => (
                <CardRow key={s.id} data-server={s.id} className="relative flex-col items-start gap-1 hover:bg-raised/50 sm:flex-row sm:items-center sm:gap-4">
                  <span className="flex min-w-0 items-center gap-2.5 sm:w-56 sm:shrink-0">
                    <ICONS.server aria-hidden className="size-4 shrink-0 text-faint" />
                    <RowLink href="/settings/notifications" className="truncate font-mono text-[13px]">
                      {s.name}
                    </RowLink>
                  </span>
                  <StatusLine status={notificationStatus(s.state)} className="flex-1" />
                </CardRow>
              ))}
            </CardList>
          </Card>
        )}
      </Section>

      <Section id="settings-about" title="About">
        <Card>
          <CardHeader title="Keelson" description="The dashboard you are using and the agent it installs on new servers." />
          <dl data-testid="about" className="grid border-y sm:grid-cols-2">
            <div className="min-w-0 px-5 py-3.5">
              <dt className="text-xs font-medium text-faint">Dashboard</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                <span className="font-mono text-fg">{about.version}</span>
                {about.releaseNotes && (
                  <a href={about.releaseNotes} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-accent-text hover:underline">
                    Release notes <ExternalLinkIcon aria-hidden className="size-3" />
                  </a>
                )}
              </dd>
            </div>
            <div className="min-w-0 border-t px-5 py-3.5 sm:border-t-0 sm:border-l">
              <dt className="text-xs font-medium text-faint">Agent it installs on servers</dt>
              <dd className={cn("mt-1 font-mono text-[13px]", about.agent ? "text-fg" : "text-faint")}>{about.agent ?? "none"}</dd>
            </div>
          </dl>
          {release && <div className="p-5">{release}</div>}
        </Card>
      </Section>
    </>
  );
}
