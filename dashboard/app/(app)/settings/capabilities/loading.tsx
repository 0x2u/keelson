import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the page: title block, the note, then a few families. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading capabilities" className="max-w-4xl">
      <div className="mb-6 space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="mb-8 h-20 w-full rounded-xl" />
      <div className="space-y-6">
        {Array.from({ length: 3 }, (_, i) => (
          <Skeleton key={i} className="h-40 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
