import { Skeleton } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";

/** The shape of a settings page while it loads: its header (icon, eyebrow, title, a line), then its cards at their heights. */
export function SettingsPageSkeleton({ label, cards, grid }: { label: string; cards: string[]; grid?: boolean }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <div className="mb-8 flex items-start gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-full max-w-xl" />
        </div>
      </div>
      <div className={cn("grid gap-4", grid && "md:grid-cols-2")}>
        {cards.map((height, i) => (
          <div key={i} className={cn("rounded-xl bg-surface p-5 shadow-card", height)}>
            <div className="flex items-center gap-3">
              <Skeleton className="size-8 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="h-3 w-full max-w-sm" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
