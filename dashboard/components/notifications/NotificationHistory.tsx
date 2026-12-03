import { StatusDot } from "@/components/ui/badge";
import { RelativeTime } from "@/components/ui/time";
import type { NotificationRecord } from "@/contract/types";
import { STATUS_LABEL } from "@/lib/notifications-core";

/** The latest notifications of a server and how their delivery ended; a failed one names the channels that did not get it. */
export function NotificationHistory({ records }: { records: readonly NotificationRecord[] }) {
  if (records.length === 0) return <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-faint">Nothing has been sent yet.</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-xl bg-sunken/50 shadow-[inset_0_0_0_1px_var(--line)]" data-slot="notification-history">
      {records.map((r, i) => {
        const status = STATUS_LABEL[r.status];
        return (
          <li key={`${r.time}-${r.type}-${i}`} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-3.5 py-2.5 text-[13px]">
            <StatusDot tone={status.tone} label={status.text} />
            <span className="min-w-0 truncate text-fg" title={r.title}>
              {r.title}
            </span>
            <RelativeTime at={r.time} className="text-xs whitespace-nowrap text-faint" />
            <span className="col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted">
              <span>{status.text}</span>
              <span className="font-mono text-faint">{r.type}</span>
              {r.failed_channels.length > 0 && <span className="font-mono text-danger-text">{r.failed_channels.join(", ")}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
