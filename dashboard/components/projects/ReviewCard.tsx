import { PrivateNetworkButton } from "@/components/projects/PrivateNetworkButton";
import { StatusBadge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import type { ReviewItem } from "@/contract/types";
import type { Tone } from "@/lib/status-core";

const VIEW: Record<ReviewItem["severity"], { tone: Tone; label: string }> = {
  warning: { tone: "warning", label: "Warning" },
  info: { tone: "muted", label: "Advice" },
};

/** What the project's file leaves out: what may happen, and what to write in the file. */
export function ReviewCard({ items, serverId, project, canEdit }: { items: ReviewItem[]; serverId: string; project: string; canEdit: boolean }) {
  const warnings = items.filter((i) => i.severity === "warning").length;
  if (items.length === 0) {
    return <Card><CardHeader title="Review" description="Backups, health checks, limits, open ports and alerts: nothing is missing in this file." actions={<StatusBadge view={{ tone: "success", label: "Nothing found" }} />} /></Card>;
  }
  return (
    <Card>
      <CardHeader
        title="Review"
        description="What this file allows and production usually does not want. Nothing is refused: change what applies to you."
        actions={<StatusBadge view={warnings > 0 ? { tone: "warning", label: warnings === 1 ? "1 warning" : `${warnings} warnings` } : { tone: "muted", label: "Advice only" }} />}
      />
      <ul className="divide-y border-t">
        {items.map((i) => (
          <li key={`${i.rule}:${i.service ?? ""}:${i.detail}`} data-rule={i.rule} className="grid gap-1 px-4 py-3 text-[13px] leading-5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <StatusBadge view={VIEW[i.severity]} />
              <span className="font-medium text-fg">{i.title}</span>
              {i.service && <span className="font-mono text-xs text-muted">{i.service}</span>}
              {i.envs.length > 0 && <span className="text-xs text-faint">{i.envs.join(", ")}</span>}
            </div>
            <p className="text-muted">{i.detail}</p>
            <p className="text-fg">{i.fix}</p>
            {i.rule === "shared-network" && <PrivateNetworkButton serverId={serverId} project={project} canDeploy={canEdit} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}
