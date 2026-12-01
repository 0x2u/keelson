import Link from "next/link";
import type { JobRun } from "@/contract/types";
import { duration } from "@/lib/format";
import { triggerLabel } from "@/lib/labels-core";
import { parseRowCounts, runAnchor } from "@/lib/run-core";
import { JobBadge } from "@/components/status";
import { RelativeTime } from "@/components/relative-time";
import { Ledger, Section, TEXT_LINK } from "@/components/servers/ledger";

/** The newest run of a kind: what it was, its status, when, how long, and for a restore the row counts. */
function LatestRun({ title, run }: { title: string; run: JobRun }) {
  const counts = parseRowCounts(run.output);
  return (
    <li data-testid={`latest-${title.toLowerCase()}`} className="space-y-1.5 px-4 py-2.5">
      <div className="flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="w-32 font-medium">{title}</span>
        <JobBadge status={run.status} />
        <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
          <RelativeTime at={run.started_at} />
          <span className="tabular">{run.finished_at ? duration(run.started_at, run.finished_at) : "In progress"}</span>
          <span>{triggerLabel(run.trigger)}</span>
        </span>
        {run.output && (
          <Link href={`?run=${encodeURIComponent(run.id)}#${runAnchor(run.id)}`} className={`${TEXT_LINK} ml-auto`}>
            Full output
          </Link>
        )}
      </div>
      {run.detail && <p className="break-words text-destructive-text">{run.detail}</p>}
      {counts && (
        <div>
          <p className="text-muted-foreground">{counts.summary}</p>
          <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
            {counts.tables.map((t) => (
              <li key={t.name}>
                {t.name} <span className="tabular">{t.rows.toLocaleString("en-US")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/** What the last backup and the last restore did, before the tables of runs. Nothing when neither has run. */
export function LatestRuns({ backup, restore }: { backup?: JobRun; restore?: JobRun }) {
  if (!backup && !restore) return null;
  return (
    <Section title="Latest runs">
      <Ledger>
        {restore && <LatestRun title="Latest restore" run={restore} />}
        {backup && <LatestRun title="Latest backup" run={backup} />}
      </Ledger>
    </Section>
  );
}
