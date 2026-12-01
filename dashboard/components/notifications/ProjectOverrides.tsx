"use client";

import { useState } from "react";
import { ChannelChips } from "@/components/notifications/ChannelChips";
import { SlotEditor } from "@/components/notifications/SlotEditor";
import { Button } from "@/components/ui/button";
import { ICONS } from "@/lib/icons";
import { eventsSummary, projectSlot, type ProjectOverride, type ServerCard } from "@/lib/notifications-core";

/** One project of a server: its own channels and events when it overrides the server's, else a line that it follows them. */
function Row({ card, row }: { card: ServerCard; row: ProjectOverride }) {
  const [editing, setEditing] = useState(false);
  const library = card.picker.options.map((o) => o.ref);
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 px-4 py-3" data-project={row.project} data-overridden={row.overridden}>
      <div className="min-w-0 space-y-2">
        <p className="text-sm font-medium">{row.project}</p>
        {row.overridden ? (
          <>
            <ChannelChips channels={row.channels} serverId={card.serverId} writable={card.writable} library={library} empty="Uses the server's channels." />
            <p className="text-xs text-muted-foreground">{row.events.length > 0 ? `Events: ${eventsSummary(row.events)}` : "Uses the server's events."}</p>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Uses the server&apos;s channels.</p>
        )}
      </div>
      {card.writable && (
        <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)}>
          {row.overridden ? <ICONS.edit /> : <ICONS.add />}
          {row.overridden ? "Edit" : "Override"}
        </Button>
      )}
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
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">No project yet.</p>;
  return (
    <div className="space-y-6">
      {shown.map((card) => (
        <section key={card.serverId} aria-label={`Projects on ${card.serverName}`} className="space-y-2">
          <h3 className="text-sm font-medium text-muted-foreground">{card.serverName}</h3>
          <ul className="divide-y rounded-xl border">
            {card.overrides.map((row) => (
              <Row key={row.project} card={card} row={row} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
