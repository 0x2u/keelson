import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the notifications page: title block, a card per server, then the list of project overrides. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading notification settings">
      <div className="mb-6 space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="space-y-10">
        <div className="space-y-4">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-64 w-full rounded-xl" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
        <div className="space-y-4">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      </div>
    </div>
  );
}
