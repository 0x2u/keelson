import type { ReactNode } from "react";
import { KeelsonTile } from "@/components/ui/brand";
import { cn } from "@/lib/utils";

/** The frame of the pages shown before there is a session (sign in, setup): the mark and the form, in one column. */
export function AuthShell({ title, description, children, wide, footer, lead }: { title: ReactNode; description?: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode; /** Above the title: where a multi-step flow stands. */ lead?: ReactNode }) {
  return (
    <main id="main" className="flex min-h-dvh items-start justify-center px-5 pt-[14vh] pb-12">
      <div className={cn("w-full", wide ? "max-w-lg" : "max-w-sm")}>
        <div className="mb-10 flex items-center gap-2.5">
          <KeelsonTile />
          <span className="text-[15px] font-semibold">Keelson</span>
        </div>
        {lead && <div className="mb-6">{lead}</div>}
        <h1 className="text-xl leading-7 font-semibold">{title}</h1>
        {description && <p className="mt-1 text-sm leading-6 text-muted">{description}</p>}
        <div className="mt-6">{children}</div>
        {footer && <div className="mt-8 border-t pt-4 text-[13px] text-muted">{footer}</div>}
      </div>
    </main>
  );
}
