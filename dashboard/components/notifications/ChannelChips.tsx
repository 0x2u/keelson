"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { assignConnectionAction } from "@/app/connections-actions";
import { ConnectionName, TypeIcon } from "@/components/connections/parts";
import { reportOutcome } from "@/components/connections/report";
import { toastActionError } from "@/components/kit/actions";
import { StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/overlay";
import { needsAssignment, type ChannelState, type ChannelStatus } from "@/lib/notifications-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const STATE: Record<ChannelState, { label: string; tone: Tone }> = {
  ready: { label: "On this server", tone: "success" },
  absent: { label: "Not on this server", tone: "warning" },
  incomplete: { label: "Missing a secret", tone: "warning" },
  invalid: { label: "Not a connection", tone: "danger" },
  unknown: { label: "Not known", tone: "muted" },
};

/** Puts the channel's connection on the server, from the library: the file already names it, the server does not hold it yet. */
function AssignButton({ channel, serverId }: { channel: ChannelStatus; serverId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function assign() {
    setPending(true);
    try {
      const r = await assignConnectionAction({ type: channel.type, name: channel.name, servers: [serverId] });
      if (!r.ok) {
        toastActionError(`Could not put ${channel.ref} on this server`, r.error);
        return;
      }
      reportOutcome(`Assigned ${channel.ref}`, r.value);
      router.refresh();
    } catch {
      toast.error("The request failed before the dashboard answered.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Button type="button" size="xs" loading={pending} onClick={() => void assign()}>
      Put on this server
    </Button>
  );
}

/**
 * The channels of a file as chips: the connection, and whether the server holds it. A channel the server does not hold would
 * fail at the agent ("not defined in this file"): it says so, and offers the library's connection of that name when there is one
 * (`library` lists the references the library holds).
 */
export function ChannelChips({ channels, serverId, writable, library, empty }: { channels: readonly ChannelStatus[]; serverId: string; writable: boolean; library: readonly string[]; empty: string }) {
  if (channels.length === 0) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <ul className="flex flex-wrap gap-2" data-slot="channel-chips">
      {channels.map((c) => {
        const state = STATE[c.state];
        const fix = needsAssignment(c);
        return (
          <li
            key={c.ref}
            data-channel={c.ref}
            data-state={c.state}
            className={cn(
              "flex max-w-full flex-wrap items-center gap-2 rounded-xl bg-raised/70 py-1.5 pr-2 pl-1.5 shadow-[inset_0_0_0_1px_var(--line)]",
              state.tone === "warning" && "bg-warning-soft/50 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--warning)_30%,transparent)]",
              state.tone === "danger" && "bg-danger-soft/50 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--danger)_30%,transparent)]",
            )}
          >
            <TypeIcon type={c.type} size="sm" className="size-6 rounded-md [&_svg]:size-3" />
            <ConnectionName refText={c.ref} className="min-w-0 truncate text-[12.5px]" />
            <Tooltip content={c.message}>
              <span tabIndex={0} className="inline-flex items-center gap-1.5 rounded-sm text-xs text-muted outline-none focus-visible:ring-2 focus-visible:ring-accent">
                <StatusDot tone={state.tone} className="size-1.5" />
                {state.label}
              </span>
            </Tooltip>
            {fix && (library.includes(c.ref) ? writable && <AssignButton channel={c} serverId={serverId} /> : <span className="text-xs text-faint">Not in the connection library</span>)}
          </li>
        );
      })}
    </ul>
  );
}
