"use client";

import { useState } from "react";
import { ChannelChips } from "@/components/notifications/ChannelChips";
import { NotificationHistory } from "@/components/notifications/NotificationHistory";
import { RulesDialog } from "@/components/notifications/RulesDialog";
import { SlotEditor } from "@/components/notifications/SlotEditor";
import { TestNotificationsButton } from "@/components/notifications/TestNotificationsButton";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ICONS } from "@/lib/icons";
import { DEFAULT_CERT_WARN_DAYS, DEFAULT_COOLDOWN, DEFAULT_DISK_PERCENT, DEFAULT_MEMORY_PERCENT, eventsSummary, serverSlot, type NotificationsBlock, type ServerCard } from "@/lib/notifications-core";

/** The thresholds a server uses, each with the agent's default when the file names none. */
function Rules({ block }: { block: NotificationsBlock }) {
  const rows: [string, string][] = [
    ["Events", eventsSummary(block.events)],
    ["Disk full at", `${block.diskPercent ?? DEFAULT_DISK_PERCENT}%`],
    ["Memory low at", `${block.memoryPercent ?? DEFAULT_MEMORY_PERCENT}% in use`],
    ["Certificate warning", `${block.certWarnDays ?? DEFAULT_CERT_WARN_DAYS} days before`],
    ["Cooldown", block.cooldown ?? DEFAULT_COOLDOWN],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
      {rows.map(([term, value]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One server: where its alerts go, the rules that raise them, a test of the channels and the latest notifications. */
export function ServerNotificationsCard({ card }: { card: ServerCard }) {
  const [editing, setEditing] = useState<"channels" | "rules" | null>(null);
  const config = card.config?.ok ? card.config.value : undefined;
  const library = card.picker.options.map((o) => o.ref);
  const done = () => setEditing(null);

  return (
    <Card data-server={card.serverId} data-reach={card.reach}>
      <CardHeader>
        <CardTitle>{card.serverName}</CardTitle>
        <CardDescription>{config ? (card.channels.length === 0 ? "No channel: events are only logged." : `${card.channels.length} ${card.channels.length === 1 ? "channel" : "channels"}`) : "Where this server sends its alerts."}</CardDescription>
        {config && card.writable && (
          <CardAction className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing("channels")}>
              <ICONS.edit />
              Channels
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing("rules")}>
              <ICONS.configuration />
              Alert rules
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        {card.reach === "loading" && <Notice tone="info">This server has not answered yet. Its settings appear when it does.</Notice>}
        {card.reach === "down" && <Notice tone="warning" title="This server does not answer">{card.error ?? "Its notification settings cannot be read or changed until it does."}</Notice>}
        {card.reach === "up" && card.config?.ok === false && <Notice tone="warning" title="The notification settings cannot be shown">{card.config.error}</Notice>}
        {config && (
          <>
            <ChannelChips channels={card.channels} serverId={card.serverId} writable={card.writable} library={library} empty="No channel. Add one to be told when something needs a look." />
            <Rules block={config.block} />
            <TestNotificationsButton serverId={card.serverId} disabled={!card.writable || card.channels.length === 0} />
            <div className="space-y-2">
              <h3 className="text-sm font-medium">Latest notifications</h3>
              <NotificationHistory records={card.history} />
            </div>
          </>
        )}
      </CardContent>
      {config && editing === "channels" && (
        <SlotEditor
          slot={serverSlot(card.serverId)}
          title={`Channels of ${card.serverName}`}
          description="The connections that get this server's events. A connection that is not on the server yet is put on it when you choose it."
          hash={config.hash}
          channels={config.block.channels}
          events={[]}
          picker={card.picker}
          onDone={done}
          onCancel={done}
        />
      )}
      {config && editing === "rules" && <RulesDialog serverId={card.serverId} serverName={card.serverName} hash={config.hash} block={config.block} onClose={done} />}
    </Card>
  );
}
