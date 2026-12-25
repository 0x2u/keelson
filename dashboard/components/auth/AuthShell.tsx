import type { ReactNode } from "react";
import { KeelsonMark } from "@/components/ui/brand";
import { cn } from "@/lib/utils";

/** The frame of the pages shown before there is a session (sign in, setup): the mark, and the form on a card. */
export function AuthShell({ title, description, children, wide, footer, lead }: { title: ReactNode; description?: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode; /** Above the title: where a multi-step flow stands. */ lead?: ReactNode }) {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center px-4 pt-[14vh] pb-12">
      <div className={cn("w-full", wide ? "max-w-xl" : "max-w-[360px]")}>
        <p className="mb-6 flex items-center gap-2 text-sm font-semibold">
          <KeelsonMark className="size-5" /> Keelson
        </p>
        <div className="rounded-xl bg-surface p-6 shadow-card">
          {lead && <div className="mb-6">{lead}</div>}
          <h1 className="text-lg leading-6 font-semibold">{title}</h1>
          {description && <p className="mt-1 text-[13px] leading-5 text-muted">{description}</p>}
          <div className="mt-5">{children}</div>
        </div>
        {footer && <div className="mt-4 text-[13px] text-muted">{footer}</div>}
      </div>
    </main>
  );
}
