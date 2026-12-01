import { RelativeTime } from "@/components/relative-time";
import { Badge } from "@/components/ui/badge";
import type { NotificationRecord } from "@/contract/types";
import { STATUS_LABEL } from "@/lib/notifications-core";

/** The latest notifications of a server and how their delivery ended; a failed one names the channels that did not get it. */
export function NotificationHistory({ records }: { records: readonly NotificationRecord[] }) {
  if (records.length === 0) return <p className="text-sm text-muted-foreground">Nothing has been sent yet.</p>;
  return (
    <ul className="divide-y rounded-lg border" data-slot="notification-history">
      {records.map((r, i) => {
        const status = STATUS_LABEL[r.status];
        return (
          <li key={`${r.time}-${r.type}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
            <Badge variant={status.tone}>{status.text}</Badge>
            <span className="min-w-0 flex-1 truncate">{r.title}</span>
            {r.failed_channels.length > 0 && <span className="font-mono text-xs text-destructive-text">{r.failed_channels.join(", ")}</span>}
            <span className="font-mono text-xs text-muted-foreground">{r.type}</span>
            <RelativeTime at={r.time} className="text-xs text-muted-foreground" />
          </li>
        );
      })}
    </ul>
  );
}
