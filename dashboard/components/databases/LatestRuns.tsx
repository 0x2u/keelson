import { ArrowDownIcon } from "lucide-react";
import Link from "next/link";
import type { JobRun } from "@/contract/types";
import { JobBadge } from "@/components/kit/status";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Section } from "@/components/ui/page";
import { RelativeTime } from "@/components/ui/time";
import { duration } from "@/lib/format";
import { triggerLabel } from "@/lib/labels-core";
import { parseRowCounts, runAnchor } from "@/lib/run-core";

/** The newest run of a kind: what it was, its status, when, how long, and for a restore the row counts. */
function LatestRun({ title, run }: { title: string; run: JobRun }) {
  const counts = parseRowCounts(run.output);
  return (
    <Card data-testid={`latest-${title.toLowerCase().replace(" ", "-")}`}>
      <CardHeader
        titleAs="h3"
        title={title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <RelativeTime at={run.started_at} />
            <span className="tabular">{run.finished_at ? duration(run.started_at, run.finished_at) : "In progress"}</span>
            <span>{triggerLabel(run.trigger)}</span>
          </span>
        }
        actions={<JobBadge status={run.status} />}
      />
      {(run.detail || counts || run.output) && (
        <CardBody className="grid gap-3 text-[13px]">
          {run.detail && <p className="text-danger-text [overflow-wrap:anywhere]">{run.detail}</p>}
          {counts && (
            <div className="grid gap-2">
              <p className="text-muted">{counts.summary}</p>
              <ul className="flex flex-wrap gap-1.5">
                {counts.tables.map((t) => (
                  <li key={t.name} className="inline-flex items-center gap-2 rounded-md bg-sunken px-2 py-1 font-mono text-[12px] shadow-[inset_0_0_0_1px_var(--line)]">
                    <span className="text-muted">{t.name}</span>
                    <span className="tabular text-fg">{t.rows.toLocaleString("en-US")}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {run.output && (
            <Link href={`?run=${encodeURIComponent(run.id)}#${runAnchor(run.id)}`} className="inline-flex w-fit items-center gap-1 rounded-sm font-medium text-accent-text underline-offset-4 hover:underline">
              Full output
              <ArrowDownIcon className="size-3.5" aria-hidden />
            </Link>
          )}
        </CardBody>
      )}
    </Card>
  );
}

/** What the last backup and the last restore did, before the lists of runs. Nothing when neither has run. */
export function LatestRuns({ backup, restore }: { backup?: JobRun; restore?: JobRun }) {
  if (!backup && !restore) return null;
  return (
    <Section title="Latest runs" description="The last backup and the last restore, in short.">
      <div className="grid gap-4 md:grid-cols-2">
        {restore && <LatestRun title="Latest restore" run={restore} />}
        {backup && <LatestRun title="Latest backup" run={backup} />}
      </div>
    </Section>
  );
}
