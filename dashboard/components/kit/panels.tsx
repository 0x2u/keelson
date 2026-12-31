import type { ReactNode } from "react";
import { splitMessage } from "@/components/home/NeedsAttention";
import { siteVerdict } from "@/components/projects/SiteState";
import { StatusDot } from "@/components/ui/badge";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { AttentionItem } from "@/lib/attention-core";
import { nameOf, type Operation } from "@/lib/console-core";
import { versionText } from "@/lib/image-ref-core";
import type { SiteCheck } from "@/lib/site-watch-core";
import { formatMs } from "@/lib/traffic-core";
import { cn } from "@/lib/utils";

// The lists of what happens now, each in a panel that scrolls inside: the Monitoring page is made of them, and the other
// pages put one beside what they show when the screen has the place.

export interface PanelHead {
  /** What the panel is, read aloud; its heading too when `title` gives none. */
  label: string;
  title?: ReactNode;
  className?: string;
}

/** A panel: what it is, a word of its state, and what it lists, scrolled inside. `bare` leaves the inside to its content. */
export function Panel({ label, title = label, className, note, empty, bare = false, children }: PanelHead & { note?: ReactNode; empty?: ReactNode; bare?: boolean; children: ReactNode }) {
  return (
    <section aria-label={label} className={cn("flex min-w-0 flex-col overflow-hidden rounded-xl bg-surface shadow-card", className)}>
      <header className="flex items-baseline justify-between gap-3 border-b px-4 py-2.5">
        <h2 className="min-w-0 truncate text-[13px] font-medium text-fg">{title}</h2>
        {note !== undefined && <span className="shrink-0 text-xs text-muted tabular">{note}</span>}
      </header>
      {empty ? <p className="p-4 text-[13px] text-muted">{empty}</p> : bare ? <div className="flex min-h-0 flex-1 flex-col">{children}</div> : <ul className="min-h-0 flex-1 divide-y overflow-y-auto">{children}</ul>}
    </section>
  );
}

export const PanelNote = ({ children }: { children: ReactNode }) => <li className="p-4 text-[13px] text-muted">{children}</li>;

/** One line of a list: its state, what it is, what is to know of it, a figure at the right. */
export function PanelRow({ href, external = false, lead, title, detail, side, wrap = false }: { href?: string; external?: boolean; lead?: ReactNode; title: ReactNode; detail?: ReactNode; side?: ReactNode; /** They are sentences: the title is read whole, and the detail over a few lines. */ wrap?: boolean }) {
  return (
    <li className="relative flex items-start gap-3 px-4 py-2 transition-colors hover:bg-sunken">
      {lead}
      <div className="min-w-0 flex-1">
        <p className={wrap ? "text-[13px] leading-5 [overflow-wrap:anywhere]" : "truncate text-[13px] leading-5"}>
          {href === undefined ? title : external ? (
            <a href={href} target="_blank" rel="noreferrer" className="font-medium outline-none after:absolute after:inset-0">
              {title}
            </a>
          ) : (
            <RowLink href={href}>{title}</RowLink>
          )}
        </p>
        {detail && <p className={cn("text-xs text-muted", wrap ? "line-clamp-3 [overflow-wrap:anywhere]" : "truncate")}>{detail}</p>}
      </div>
      {side && <span className="shrink-0 text-xs leading-5 text-muted tabular">{side}</span>}
    </li>
  );
}

/** The open alarms, the most urgent first. */
export function AlarmsPanel({ items, ...head }: PanelHead & { items: readonly AttentionItem[] }) {
  return (
    <Panel {...head} note={items.length > 0 ? items.length : undefined} empty={items.length === 0 && "Nothing needs a look."}>
      {items.map((i) => {
        const { what, why } = splitMessage(i.message);
        return (
          <PanelRow
            key={i.id}
            href={i.actions[0].href}
            lead={<StatusDot tone={i.severity === "critical" ? "danger" : i.severity === "warning" ? "warning" : "info"} label={i.severity} className="mt-1.5" />}
            title={what}
            wrap
            detail={why ? <span title={why}>{`${i.server.name} · ${why}`}</span> : i.server.name}
            side={i.since && <RelativeTime at={i.since} />}
          />
        );
      })}
    </Panel>
  );
}

/** The sites as their visitors get them, the ones that are down first. */
export function SitesPanel({ sites, ...head }: PanelHead & { sites: readonly SiteCheck[] }) {
  const sorted = [...sites].sort((a, b) => Number(b.down) - Number(a.down) || Number(a.outcome === "up") - Number(b.outcome === "up") || a.host.localeCompare(b.host));
  return (
    <Panel {...head} note={sorted.length > 0 ? `${sorted.filter((s) => s.outcome === "up").length} of ${sorted.length} up` : undefined} empty={sorted.length === 0 && "Nothing visited yet: a site that is live is visited every minute."}>
      {sorted.map((s) => {
        const { tone, label } = siteVerdict(s);
        return (
          <PanelRow
            key={`${s.serverId}|${s.host}`}
            external
            href={`https://${s.host}`}
            lead={<StatusDot tone={tone} label={label} className="mt-1.5" />}
            title={s.host}
            detail={
              <>
                {s.outcome === "up" ? "Up" : label}
                {s.failingSince !== null && <> since <RelativeTime at={s.failingSince} /></>} · seen <RelativeTime at={s.checkedAt} />
              </>
            }
            side={s.outcome === "up" && s.durationMs !== null ? formatMs(s.durationMs) : undefined}
          />
        );
      })}
    </Panel>
  );
}

/** Deployments, the ones under way first, by the name of their commit. `server` names the one of each, where there are several. */
export function ChangesPanel({ changes, server = false, note, empty = "Nothing was deployed yet.", ...head }: PanelHead & { changes: readonly Operation[]; server?: boolean; note?: ReactNode; empty?: string }) {
  return (
    <Panel {...head} note={note} empty={changes.length === 0 && empty}>
      {changes.map((o) => (
        <PanelRow
          key={`${o.serverId}|${o.id}`}
          href={o.href}
          lead={<StatusDot tone={o.view.tone} live={o.view.live} label={o.view.label} className="mt-1.5" />}
          title={o.title ?? `${nameOf(o.ref)}${o.version ? ` ${versionText(o.version)}` : ""}`}
          detail={[o.title && nameOf(o.ref), ...(o.error ? [o.error] : [o.view.label, server && o.serverName, o.by && `by ${o.by}`])].filter(Boolean).join(" · ")}
          side={<RelativeTime at={o.finishedAt ?? o.startedAt} />}
        />
      ))}
    </Panel>
  );
}
