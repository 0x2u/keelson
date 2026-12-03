import { Skeleton } from "@/components/ui/feedback";

/** The activity page's shape: header, the filter card, then a day of events. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading activity" className="space-y-6">
      <div className="space-y-2 pb-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <Skeleton className="h-[92px] rounded-xl" />
      <Skeleton className="h-4 w-40" />
      <div className="overflow-hidden rounded-xl bg-surface shadow-card">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 border-b px-5 py-3 last:border-0">
            <Skeleton className="size-7 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-64 max-w-full" />
              <Skeleton className="h-3 w-40" />
            </div>
            <Skeleton className="hidden h-4 w-24 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}
