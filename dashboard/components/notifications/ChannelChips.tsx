"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { assignConnectionAction } from "@/app/connections-actions";
import { reportOutcome } from "@/components/connections/report";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toastActionError } from "@/components/unlock";
import { ICONS } from "@/lib/icons";
import { needsAssignment, type ChannelState, type ChannelStatus } from "@/lib/notifications-core";

const STATE: Record<ChannelState, { label: string; variant: "success" | "warning" | "danger" | "muted" }> = {
  ready: { label: "On this server", variant: "success" },
  absent: { label: "Not on this server", variant: "warning" },
  incomplete: { label: "Missing a secret", variant: "warning" },
  invalid: { label: "Not a connection", variant: "danger" },
  unknown: { label: "Not known", variant: "muted" },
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
    <Button type="button" variant="outline" size="xs" loading={pending} onClick={() => void assign()}>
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
  if (channels.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2" data-slot="channel-chips">
      {channels.map((c) => {
        const state = STATE[c.state];
        return (
          <li key={c.ref} className="flex flex-wrap items-center gap-2" data-channel={c.ref} data-state={c.state}>
            <Badge variant="outline" className="font-mono">
              <ICONS.notification />
              {c.ref}
            </Badge>
            {c.type !== "" && <span className="text-xs text-muted-foreground">{c.type}</span>}
            <Badge variant={state.variant} title={c.message}>
              {state.label}
            </Badge>
            {needsAssignment(c) && (library.includes(c.ref) ? writable && <AssignButton channel={c} serverId={serverId} /> : <span className="text-xs text-muted-foreground">Not in the connection library</span>)}
          </li>
        );
      })}
    </ul>
  );
}
