"use client";

import { PencilIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { GatedButton } from "@/components/kit/actions";
import { ChannelChips } from "@/components/notifications/ChannelChips";
import { SlotEditor } from "@/components/notifications/SlotEditor";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { projectHref } from "@/lib/nav-core";
import { eventsSummary, projectSlot, type ProjectOverride, type ServerCard } from "@/lib/notifications-core";

/** One project of a server: its own channels and events when it overrides the server's, else a line that it follows them. */
function Row({ card, row }: { card: ServerCard; row: ProjectOverride }) {
  const [editing, setEditing] = useState(false);
  const library = card.picker.options.map((o) => o.ref);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4" data-project={row.project} data-overridden={row.overridden}>
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={projectHref(row.project)} className="rounded-sm text-[13px] font-medium text-fg hover:underline">
              {row.project}
            </Link>
            {row.overridden ? <Badge tone="accent">Own channels</Badge> : <Badge tone="muted">Follows the server</Badge>}
          </div>
          {row.overridden ? (
            <>
              <ChannelChips channels={row.channels} serverId={card.serverId} writable={card.writable} library={library} empty="Uses the server's channels." />
              <p className="text-xs text-muted">{row.events.length > 0 ? `Events: ${eventsSummary(row.events)}` : "Uses the server's events."}</p>
            </>
          ) : (
            <p className="text-[13px] text-muted">Uses the server&apos;s channels.</p>
          )}
        </div>
      </div>
      <GatedButton canDeploy={card.writable} size="sm" variant={row.overridden ? "secondary" : "ghost"} onClick={() => setEditing(true)}>
        {row.overridden ? <PencilIcon aria-hidden /> : <PlusIcon aria-hidden />}
        {row.overridden ? "Edit" : "Override"}
      </GatedButton>
      {editing && (
        <SlotEditor
          slot={projectSlot(card.serverId, row.project)}
          title={`Notifications of ${row.project}`}
          description={`Replaces the channels and events of ${card.serverName} for this project. Remove every channel and choice to follow the server again.`}
          hash={row.hash}
          channels={row.channels.map((c) => c.ref)}
          events={row.events}
          picker={card.picker}
          onDone={() => setEditing(false)}
          onCancel={() => setEditing(false)}
        />
      )}
    </li>
  );
}

/** The projects of the servers that answer, by server: those with an override first. */
export function ProjectOverrides({ cards }: { cards: readonly ServerCard[] }) {
  const shown = cards.filter((c) => c.reach === "up" && c.overrides.length > 0);
  if (shown.length === 0) return <p className="rounded-xl border border-dashed border-line-strong px-5 py-6 text-center text-[13px] text-muted">No project yet.</p>;
  return (
    <div className="grid gap-4">
      {shown.map((card) => {
        const own = card.overrides.filter((o) => o.overridden).length;
        return (
          <Card key={card.serverId} aria-label={`Projects on ${card.serverName}`} role="region" className="overflow-hidden">
            <div className="flex items-center gap-2 px-5 py-3 text-[13px]">
              <ICONS.server aria-hidden className="size-3.5 text-faint" />
              <span className="font-medium text-fg">{card.serverName}</span>
              <span className="text-faint">
                {card.overrides.length} {card.overrides.length === 1 ? "project" : "projects"}
                {own > 0 ? `, ${own} with their own channels` : ""}
              </span>
            </div>
            <ul className="divide-y border-t">
              {card.overrides.map((row) => (
                <Row key={row.project} card={card} row={row} />
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}
