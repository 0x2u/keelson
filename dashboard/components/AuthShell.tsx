import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { KeelsonMark, KeelsonWordmark } from "@/components/brand";

/**
 * The frame of the pages that are shown before there is a session: the mark, the name and the card under them, on the
 * plain page.
 */
export function AuthShell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-10">
      <div className={cn("relative w-full space-y-6", wide ? "max-w-md" : "max-w-sm")}>
        <div className="flex flex-col items-center gap-3">
          <KeelsonMark className="size-14" />
          <div className="flex flex-col items-center gap-1">
            <KeelsonWordmark className="text-2xl" />
            <p className="text-sm text-muted-foreground">Sure deploys. Proven backups.</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
