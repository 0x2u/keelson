import type { ReactNode } from "react";
import { StatusDot } from "@/components/ui/badge";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const SIZE = {
  xs: "size-5 rounded-sm text-[10px] [&_svg]:size-3",
  md: "size-10 rounded-md text-[15px] [&_svg]:size-5",
  lg: "size-14 rounded-lg text-[22px] [&_svg]:size-7",
} as const;

/**
 * The tile that stands for an application, a project or a machine: its initial, or an icon, on brushed graphite. `status` puts
 * its state in the corner, the way a badge sits on an icon. Decorative: the name is always written next to it.
 */
export function AppTile({ name, icon, status, size = "md", className }: { name: string; icon?: ReactNode; status?: { tone: Tone; label: string; live?: boolean }; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <span
        aria-hidden
        className={cn("inline-flex items-center justify-center bg-linear-to-b from-(--tile-top) to-(--tile-bottom) font-semibold text-(--tile-fg) uppercase shadow-[inset_0_0_0_1px_var(--line),0_2px_6px_-2px_rgb(0_0_0/0.35)]", SIZE[size])}
      >
        {icon ?? initial(name)}
      </span>
      {status && (
        <span className="absolute -right-0.5 -bottom-0.5 inline-flex rounded-full bg-surface p-[2.5px]">
          <StatusDot tone={status.tone} live={status.live} label={status.label} />
        </span>
      )}
    </span>
  );
}

/** The first letter or digit of a name. */
function initial(name: string): string {
  return /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?";
}
