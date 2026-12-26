"use client";

import { PencilIcon, SlidersHorizontalIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Disclosure } from "@/components/ui/disclosure";
import { GatedButton } from "@/components/kit/actions";
import { ServerStatusBadge } from "@/components/kit/status";
import { AlertLinks } from "@/components/notifications/AlertLinks";
import { ChannelChips } from "@/components/notifications/ChannelChips";
import { MissingAlerts } from "@/components/notifications/MissingAlerts";
import { NotificationHistory } from "@/components/notifications/NotificationHistory";
import { RulesDialog } from "@/components/notifications/RulesDialog";
import { SlotEditor } from "@/components/notifications/SlotEditor";
import { TestNotificationsButton, TestResults } from "@/components/notifications/TestNotificationsButton";
import { Card } from "@/components/ui/card";
import { FactRows } from "@/components/ui/data";
import { Callout } from "@/components/ui/feedback";
import type { TestResult } from "@/contract/types";
import { READ_ONLY_REASON } from "@/lib/gate-core";
import { serverHref, serverTabHref } from "@/lib/nav-core";
import {
  DEFAULT_CERT_WARN_DAYS,
  DEFAULT_COOLDOWN,
  DEFAULT_DISK_PERCENT,
  DEFAULT_EVENTS,
  DEFAULT_MEMORY_PERCENT,
  eventLabel,
  eventsSummary,
  serverSlot,
  type NotificationsBlock,
  type ServerCard,
} from "@/lib/notifications-core";

function Heading({ children }: { children: string }) {
  return <h3 className="mb-2.5 text-xs font-medium text-faint">{children}</h3>;
}

/** The events a server sends, as the labels people read; the agent's default list when the file names none. */
function Events({ block }: { block: NotificationsBlock }) {
  const events = block.events ?? DEFAULT_EVENTS;
  if (events.length === 0) return <p className="text-[13px] text-muted">No events: nothing is sent.</p>;
  return (
    <Disclosure variant="inline" summary={`${eventsSummary(block.events)} go to these channels`} contentClassName="pt-3 pl-5.5">
      <ul className="flex flex-wrap gap-1.5">
        {events.map((e) => (
          <li key={e} title={e} className="rounded-md bg-raised px-2 py-1 text-xs text-muted shadow-[inset_0_0_0_1px_var(--line)]">
            {eventLabel(e)}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** The thresholds a server uses, each with the agent's default when the file names none. */
function Rules({ block }: { block: NotificationsBlock }) {
  const value = (set: boolean, text: string) => (set ? text : <span className="text-muted">{text} (default)</span>);
  return (
    <FactRows
      rows={[
        { label: "Events", value: eventsSummary(block.events) },
        { label: "Disk full at", value: value(block.diskPercent !== null, `${block.diskPercent ?? DEFAULT_DISK_PERCENT}%`) },
        { label: "Memory low at", value: value(block.memoryPercent !== null, `${block.memoryPercent ?? DEFAULT_MEMORY_PERCENT}% in use`) },
        { label: "Certificate warning", value: value(block.certWarnDays !== null, `${block.certWarnDays ?? DEFAULT_CERT_WARN_DAYS} days before`) },
        { label: "Cooldown", value: value(block.cooldown !== null, block.cooldown ?? DEFAULT_COOLDOWN) },
      ]}
    />
  );
}

/** One server: where its alerts go, the rules that raise them, a test of the channels and the latest notifications. */
export function ServerNotificationsCard({ card }: { card: ServerCard }) {
  const [editing, setEditing] = useState<"channels" | "rules" | null>(null);
  const [result, setResult] = useState<TestResult | null>(null);
  const config = card.config?.ok ? card.config.value : undefined;
  const library = card.picker.options.map((o) => o.ref);
  const done = () => setEditing(null);
  const behind = card.channels.filter((c) => c.state !== "ready").length;

  return (
    <Card data-server={card.serverId} data-reach={card.reach} className="overflow-hidden">
      <div className="flex flex-wrap items-start gap-3 px-4 pt-4 pb-4">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-[15px] leading-6 font-semibold">
              <Link href={serverHref(card.serverId)} className="rounded-sm hover:underline">
                {card.serverName}
              </Link>
            </h2>
            <ServerStatusBadge reach={card.reach} />
          </div>
          <p className="mt-0.5 text-[13px] text-muted">
            {config
              ? card.channels.length === 0
                ? "No channel: events are only logged."
                : `${card.channels.length} ${card.channels.length === 1 ? "channel" : "channels"}${behind > 0 ? `, ${behind} not ready` : ""}`
              : "Where this server sends its alerts."}
          </p>
        </div>
        {config && (
          <div className="flex flex-wrap items-center gap-2">
            <TestNotificationsButton
              serverId={card.serverId}
              disabledReason={!card.writable ? READ_ONLY_REASON : card.channels.length === 0 ? "Add a channel first: there is nothing to test." : null}
              onResult={setResult}
            />
            <GatedButton canDeploy={card.writable} size="sm" onClick={() => setEditing("channels")}>
              <PencilIcon aria-hidden />
              Channels
            </GatedButton>
            <GatedButton canDeploy={card.writable} size="sm" onClick={() => setEditing("rules")}>
              <SlidersHorizontalIcon aria-hidden />
              Alert rules
            </GatedButton>
          </div>
        )}
      </div>

      <div className="grid gap-6 border-t px-4 py-5">
        {card.reach === "loading" && <Callout tone="info">This server has not answered yet. Its settings appear when it does.</Callout>}
        {card.reach === "down" && (
          <Callout tone="warning" title="This server does not answer">
            {card.error ?? "Its notification settings cannot be read or changed until it does."}
          </Callout>
        )}
        {card.reach === "up" && card.config?.ok === false && (
          <Callout
            tone="warning"
            title="The notification settings cannot be shown"
            actions={
              <Link href={serverTabHref(card.serverId, "config")} className="inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">
                Open the file
              </Link>
            }
          >
            {card.config.error}
          </Callout>
        )}
        {result !== null && <TestResults result={result} onDismiss={() => setResult(null)} />}
        {config && (
          <>
            {card.channels.length > 0 && <MissingAlerts serverId={card.serverId} hash={config.hash} events={config.block.events ?? []} missing={card.missing} writable={card.writable} />}
            <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-10">
              <div className="min-w-0">
                <Heading>Channels</Heading>
                <ChannelChips channels={card.channels} serverId={card.serverId} writable={card.writable} library={library} empty="No channel. Add one to be told when something needs a look." />
                {card.channels.length > 0 && (
                  <div className="mt-3">
                    <Events block={config.block} />
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <Heading>Rules</Heading>
                <Rules block={config.block} />
              </div>
            </div>
            {card.channels.length > 0 && (
              <div>
                <Heading>Links</Heading>
                <AlertLinks serverId={card.serverId} hash={config.hash} current={config.block.dashboardUrl} own={card.dashboardUrl} writable={card.writable} />
              </div>
            )}
            <div>
              <Heading>Latest notifications</Heading>
              <NotificationHistory records={card.history} />
            </div>
          </>
        )}
      </div>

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
