import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading servers">
      <div className="mb-8 flex items-start justify-between gap-4" aria-hidden>
        <div className="space-y-2">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-9 w-28" />
      </div>
      <div aria-hidden className="divide-y overflow-hidden rounded-lg border">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex h-14 items-center px-4">
            <Skeleton className="h-4 w-full max-w-md" />
          </div>
        ))}
      </div>
    </div>
  );
}
