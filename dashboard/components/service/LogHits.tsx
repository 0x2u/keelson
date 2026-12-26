"use client";

import Link from "next/link";
import { useMemo } from "react";
import { LogActions, LogRowLine, highlight } from "@/components/service/log-lines";
import { RelativeTime } from "@/components/ui/time";
import type { HitGroup } from "@/lib/log-search-core";
import { pastLogHref, versionLabel } from "@/lib/past-logs-core";

/** The lines a search found, newest first, under the log each is in. `level` says that the search kept some levels only. */
export function LogHits({ groups, text, name, summary, level, base }: { groups: HitGroup[]; text: string; name: string; summary: string; level: boolean; base: string }) {
  const pattern = useMemo(() => highlight(text), [text]);
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  return (
    <>
      <div className="flex items-center gap-1 border-t px-4 py-1.5">
        <span className="tabular mr-auto text-xs text-faint" role="status">
          {summary}
        </span>
        <LogActions rows={rows} name={`${name}-search`} />
      </div>
      <div
        role="log"
        aria-live="off"
        aria-label={`Lines found in the logs of ${name}`}
        tabIndex={0}
        className="max-h-[70vh] min-h-24 overflow-auto bg-term px-3 pb-3 font-mono text-[12px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      >
        {rows.length === 0 && (
          <p className="px-1 pt-3 text-term-faint">
            No line matches.{level && " Only lines that say their level (level=error, [error], ERROR…) can be found by it."}
          </p>
        )}
        {groups.map((g) => (
          <section key={g.rows[0].id}>
            <h3 className="sticky top-0 mb-1 border-b border-term-line bg-term px-1 pt-3 pb-1.5 font-sans text-xs text-term-faint">
              {!g.id ? (
                g.rows[0].replica ? "The containers that serve" : "The container that serves"
              ) : (
                <>
                  <Link href={`${pastLogHref(base, { id: g.id, text })}#log`} className="text-term-fg underline-offset-4 hover:underline">
                    {g.log ? versionLabel(g.log) : "A past log"}
                  </Link>
                  {g.log && (
                    <>
                      , ended <RelativeTime at={g.log.ended_at} />
                    </>
                  )}
                </>
              )}
            </h3>
            {g.rows.map((row) => (
              <LogRowLine key={row.id} row={row} pattern={pattern} wrap timestamps dated />
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
