import { ChevronRightIcon, CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import { WithCode } from "@/components/kit/inline-code";
import { Card } from "@/components/ui/card";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { AttentionItem, Severity } from "@/lib/attention-core";
import { cn } from "@/lib/utils";

const SEVERITY: Record<Severity, { label: string; Icon: typeof InfoIcon; text: string }> = {
  critical: { label: "Critical", Icon: CircleAlertIcon, text: "text-danger-text" },
  warning: { label: "Warning", Icon: TriangleAlertIcon, text: "text-warning-text" },
  info: { label: "Info", Icon: InfoIcon, text: "text-info-text" },
};

/** "shop/web is down: connection refused" as what (before the first colon outside brackets) and why (after it). */
export function splitMessage(message: string): { what: string; why?: string } {
  let depth = 0;
  for (let i = 0; i < message.length - 1; i++) {
    const c = message[i];
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (c === ":" && depth === 0 && message[i + 1] === " ") return { what: message.slice(0, i), why: message.slice(i + 2) };
  }
  return { what: message };
}

/**
 * What needs a look, most urgent first (lib/attention-core): one line each, what is wrong and why, which opens the page to act
 * from.
 */
export function NeedsAttention({ items }: { items: AttentionItem[] }) {
  const first = items.slice(0, SHOWN);
  const rest = items.slice(SHOWN);
  return (
    <Card className="overflow-hidden" data-testid="attention">
      <ul className="divide-y">
        {first.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
      {rest.length > 0 && (
        <details className="group border-t">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-[13px] font-medium text-muted outline-none select-none hover:bg-raised/50 hover:text-fg focus-visible:bg-raised/60 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 transition-transform group-open:rotate-90" aria-hidden />
            <span className="group-open:hidden">Show {rest.length} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
          </summary>
          <ul className="divide-y border-t">
            {rest.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}

/** The most urgent are shown; the rest open on demand, so a bad day does not push the projects off the page. */
const SHOWN = 3;

function Row({ item }: { item: AttentionItem }) {
  const s = SEVERITY[item.severity];
  const { what, why } = splitMessage(item.message);
  return (
    <li data-severity={item.severity} data-kind={item.kind} className="relative flex items-center gap-3.5 px-5 py-3 transition-colors hover:bg-raised/50">
      <span className={cn("shrink-0", s.text)}>
        <s.Icon className="size-4" aria-hidden />
        <span className="sr-only">{s.label}</span>
      </span>
      <div className="min-w-0 flex-1">
        <RowLink href={item.actions[0].href} className="text-sm [overflow-wrap:anywhere]">
          {what}
        </RowLink>
        {why && (
          <p className="truncate text-[13px] text-muted" title={why}>
            <WithCode text={why} />
          </p>
        )}
      </div>
      <p className="shrink-0 text-right text-xs text-faint">
        {item.server.name}
        {item.since && (
          <span className="max-sm:hidden">
            {" · "}
            <RelativeTime at={item.since} />
          </span>
        )}
      </p>
      <ChevronRightIcon className="size-4 shrink-0 text-faint" aria-hidden />
    </li>
  );
}
