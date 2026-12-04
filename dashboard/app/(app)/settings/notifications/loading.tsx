import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the notifications page: the heading, a card per server, then the project overrides. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading notification settings" className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3.5 w-96 max-w-[60vw]" />
        </div>
      </div>
      <div className="space-y-4">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-80 rounded-xl" />
        <Skeleton className="h-80 rounded-xl" />
      </div>
      <div className="space-y-4">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-40 rounded-xl" />
      </div>
    </div>
  );
}
