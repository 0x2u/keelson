import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const SIZE = {
  xs: "size-4.5 rounded-sm text-[10px] [&_svg]:size-3",
  md: "size-7 rounded-md text-xs [&_svg]:size-3.5",
  lg: "size-10 rounded-lg text-base [&_svg]:size-5",
} as const;

/** The square that stands for a project or a machine: its initial, or an icon. Decorative: the name is always written next to it. */
export function AppTile({ name, icon, size = "md", className }: { name: string; icon?: ReactNode; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center bg-raised font-medium text-muted uppercase shadow-[inset_0_0_0_1px_var(--line)]", SIZE[size], className)}>
      {icon ?? initial(name)}
    </span>
  );
}

/** The first letter or digit of a name. */
function initial(name: string): string {
  return /[\p{L}\p{N}]/u.exec(name)?.[0] ?? "?";
}
