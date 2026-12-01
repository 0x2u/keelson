import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading databases">
      <div className="mb-8 space-y-2" aria-hidden>
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-4 w-80 max-w-full" />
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
