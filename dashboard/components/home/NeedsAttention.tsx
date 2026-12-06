import { ChevronRightIcon, CircleAlertIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { WithCode } from "@/components/kit/inline-code";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { RelativeTime } from "@/components/ui/time";
import type { AttentionItem, Severity } from "@/lib/attention-core";
import { serverHref } from "@/lib/nav-core";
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
 * Everything that needs a look, most urgent first (lib/attention-core): the severity, what is wrong, why in one line, where
 * and since when, and the pages to act from. Nothing to show says so plainly.
 */
export function NeedsAttention({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return (
      <Card className="flex items-center gap-3 px-5 py-4" data-testid="attention">
        <div className="min-w-0">
          <p className="text-sm font-medium text-fg">Nothing needs you</p>
          <p className="text-[13px] text-muted">Every service serves, no decision is owed and every server answers.</p>
        </div>
      </Card>
    );
  }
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
const SHOWN = 6;

function Row({ item }: { item: AttentionItem }) {
  const s = SEVERITY[item.severity];
  const { what, why } = splitMessage(item.message);
  return (
    <li data-severity={item.severity} data-kind={item.kind} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-3.5 sm:flex-nowrap">
      <span className={cn("mt-0.5 shrink-0", s.text)}>
        <s.Icon className="size-4" aria-hidden />
        <span className="sr-only">{s.label}</span>
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">{what}</p>
        {why && (
          <p className="mt-0.5 line-clamp-2 text-[13px] text-muted" title={why}>
            <WithCode text={why} />
          </p>
        )}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-faint">
          <Link href={serverHref(item.server.id)} className="rounded-sm hover:text-fg hover:underline">
            {item.server.name}
          </Link>
          {item.since && (
            <>
              <span aria-hidden>·</span>
              <span>
                since <RelativeTime at={item.since} />
              </span>
            </>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 pl-11 sm:pl-0">
        {item.actions.map((a, i) => (
          <Button key={a.href + a.label} asChild size="xs" variant={i === 0 ? "secondary" : "ghost"}>
            <Link href={a.href}>{a.label}</Link>
          </Button>
        ))}
      </div>
    </li>
  );
}
