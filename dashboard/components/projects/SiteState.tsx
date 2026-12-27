import { StatusDot } from "@/components/ui/badge";
import { RelativeTime } from "@/components/ui/time";
import { siteReason, type SiteCheck } from "@/lib/site-watch-core";
import type { Tone } from "@/lib/status-core";

/** How a site is for its visitors, in a colour and a few words. */
export function siteVerdict(c: SiteCheck): { tone: Tone; label: string } {
  if (c.outcome === "up") return { tone: "success", label: "Visitors reach it" };
  const why = siteReason(c.outcome, c.status);
  if (c.down) return { tone: "danger", label: `Down for visitors: ${why}` };
  // One that never worked from outside may not be meant to: said, not alarmed about.
  return c.upAt === null ? { tone: "muted", label: `Not reached from outside: ${why}` } : { tone: "warning", label: `Checking again: ${why}` };
}

/** What a visitor gets of a site, as last seen from outside its server. Nothing before the first visit. */
export function SiteState({ check }: { check: SiteCheck | undefined }) {
  if (!check) return null;
  const { tone, label } = siteVerdict(check);
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted">
      <StatusDot tone={tone} />
      <span>
        {label}
        <span className="text-faint">
          {" · "}
          {check.from ? `from ${check.from}` : "from this dashboard"}, <RelativeTime at={check.checkedAt} />
        </span>
      </span>
    </span>
  );
}
