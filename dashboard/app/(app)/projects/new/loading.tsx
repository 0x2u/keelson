import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the new-project page: its header, then the three doors. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading the new project form" className="space-y-8">
      <div className="space-y-3">
        <Skeleton className="h-3 w-40" />
        <div className="flex items-center gap-4">
          <Skeleton className="size-11 rounded-xl" />
          <div className="space-y-2">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-6 w-44" />
          </div>
        </div>
        <Skeleton className="h-4 w-[28rem] max-w-full" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-64 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
