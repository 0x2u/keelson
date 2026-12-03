"use client";

import { useEffect, useState } from "react";
import { Tooltip } from "@/components/ui/overlay";
import { relativeTimeTick, timeAgo, timeUntil } from "@/lib/format";

const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/**
 * "3 min ago" / "in 5 min", with the exact local time on hover and focus. Computed in the browser only (the server's
 * clock and time zone are not the reader's), and kept current: every second while under two minutes, then every 30 s.
 */
export function RelativeTime({ at, future = false, className }: { at: string | number | Date; future?: boolean; className?: string }) {
  const [now, setNow] = useState<number | null>(null);
  const ms = new Date(at).getTime();
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(Date.now());
      id = setTimeout(tick, relativeTimeTick(ms));
    };
    tick();
    return () => clearTimeout(id);
  }, [ms]);
  const valid = !Number.isNaN(ms);
  return (
    <Tooltip content={valid ? absolute.format(new Date(ms)) : "Unknown time"}>
      <time dateTime={valid ? new Date(ms).toISOString() : undefined} tabIndex={0} className={className} suppressHydrationWarning>
        {now === null ? "\u00a0" : future ? timeUntil(ms, now) : timeAgo(ms, now)}
      </time>
    </Tooltip>
  );
}
