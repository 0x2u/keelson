import type { ReactNode } from "react";
import { AppTile } from "@/components/ui/app-tile";
import { Card } from "@/components/ui/card";
import { RowLink } from "@/components/ui/table";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const TEXT: Record<Tone, string> = { success: "text-muted", warning: "text-warning-text", danger: "text-danger-text", info: "text-info-text", muted: "text-faint" };

export const TILE_GRID = "grid gap-3 sm:grid-cols-2 xl:grid-cols-3";

/** A project or a server on Home: its name and one line, in the colour of its state when it is not fine. The rest is on its page. */
export function Tile({ name, icon, href, status, line }: { name: string; icon?: ReactNode; href: string; status: { tone: Tone; label: string; live?: boolean }; line: ReactNode }) {
  return (
    <Card interactive className="flex min-w-0 items-center gap-3.5 p-4">
      <AppTile name={name} icon={icon} status={status} />
      <div className="min-w-0 flex-1">
        <RowLink href={href} className="block truncate text-sm font-semibold">
          {name}
        </RowLink>
        <p className={cn("mt-0.5 truncate text-[13px]", TEXT[status.tone])}>{line}</p>
      </div>
    </Card>
  );
}
