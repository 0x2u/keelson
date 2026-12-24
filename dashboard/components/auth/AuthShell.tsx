import type { ReactNode } from "react";
import { KeelsonTile } from "@/components/ui/brand";
import { cn } from "@/lib/utils";

/** The frame of the pages shown before there is a session (sign in, setup): the mark, and the form on a panel over the backdrop. */
export function AuthShell({ title, description, children, wide, footer, lead }: { title: ReactNode; description?: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode; /** Above the title: where a multi-step flow stands. */ lead?: ReactNode }) {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center px-4 pt-[12vh] pb-12">
      <KeelsonTile size="lg" />
      <p className="mt-3 mb-7 text-[15px] font-semibold">Keelson</p>
      <div className={cn("w-full rounded-2xl bg-surface p-6 shadow-pop sm:p-8", wide ? "max-w-xl" : "max-w-[400px]")}>
        {lead && <div className="mb-6">{lead}</div>}
        <h1 className="text-xl leading-7 font-semibold">{title}</h1>
        {description && <p className="mt-1 text-sm leading-6 text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
        {footer && <div className="mt-8 border-t pt-4 text-[13px] text-muted">{footer}</div>}
      </div>
    </main>
  );
}
