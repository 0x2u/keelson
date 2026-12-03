import { ChevronDownIcon } from "lucide-react";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { RelativeTime } from "@/components/ui/time";
import { RowLink, Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { splitRef } from "@/lib/image-ref-core";
import type { RailItem } from "@/lib/service-view-core";

/** How many deployments show before the older ones fold away. */
const SHOWN = 8;

function Row({ d }: { d: RailItem }) {
  const { tag, digest } = splitRef(d.version);
  const label = tag ?? (digest ? `@${digest}` : d.version);
  return (
    <TR data-serving={d.serving || undefined}>
      <TD>
        <div className="flex min-w-0 items-center gap-2">
          <RowLink href={d.href} className="truncate font-mono text-[12.5px]" title={d.version}>
            {label}
          </RowLink>
          {d.serving && <span className="shrink-0 rounded-sm bg-success-soft px-1.5 text-[11px] leading-[18px] font-medium text-success-text">Serving now</span>}
        </div>
      </TD>
      <TD>
        <StatusText view={d.view} />
      </TD>
      <TD className="truncate whitespace-nowrap text-muted">
        {d.trigger}
        {d.actor && <span className="text-faint"> · {d.actor}</span>}
      </TD>
      <TD className="tabular text-right whitespace-nowrap text-muted">{d.took ?? <span className="text-faint">—</span>}</TD>
      <TD className="text-right whitespace-nowrap text-muted">
        <RelativeTime at={d.at} className="relative z-10" />
      </TD>
    </TR>
  );
}

/** Both tables (the latest, the older) share their columns, so the rows line up. */
function Cols() {
  return (
    <colgroup>
      <col className="w-[34%]" />
      <col className="w-[22%]" />
      <col className="w-[22%]" />
      <col className="w-[11%]" />
      <col className="w-[11%]" />
    </colgroup>
  );
}

function Head() {
  return (
    <THead>
      <TR>
        <TH>Version</TH>
        <TH>Outcome</TH>
        <TH>Started by</TH>
        <TH className="text-right">Took</TH>
        <TH className="text-right">When</TH>
      </TR>
    </THead>
  );
}

/**
 * The deployments of the service, newest first, one row each linking to its page: what it put in service, how it ended, what
 * started it, who, how long, when. The latest few show; the older ones unfold on demand.
 */
export function DeploymentList({ items }: { items: RailItem[] }) {
  const older = items.slice(SHOWN);
  return (
    <Card className="overflow-hidden">
      <Table aria-label="Deployments, newest first" className="min-w-[640px] table-fixed">
        <Cols />
        <Head />
        <TBody>
          {items.slice(0, SHOWN).map((d) => (
            <Row key={d.id} d={d} />
          ))}
        </TBody>
      </Table>
      {older.length > 0 && (
        <details className="group border-t">
          <summary className="flex cursor-pointer list-none items-center justify-center gap-1.5 py-2.5 text-[13px] font-medium text-muted transition-colors outline-none hover:bg-raised/50 hover:text-fg focus-visible:bg-raised/60 [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">
              Show {older.length} older {older.length === 1 ? "deployment" : "deployments"}
            </span>
            <span className="hidden group-open:inline">Hide the older deployments</span>
            <ChevronDownIcon className="size-4 transition-transform group-open:rotate-180" aria-hidden />
          </summary>
          <Table aria-label="Older deployments" className="min-w-[640px] table-fixed">
            <Cols />
            <TBody className="[&_tr:first-child]:border-t">
              {older.map((d) => (
                <Row key={d.id} d={d} />
              ))}
            </TBody>
          </Table>
        </details>
      )}
    </Card>
  );
}
