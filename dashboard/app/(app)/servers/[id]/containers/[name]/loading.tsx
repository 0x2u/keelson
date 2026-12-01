import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading container">
      <header className="mb-8 space-y-2" aria-hidden>
        <Skeleton className="h-5 w-32" />
        <div className="flex items-center gap-3">
          <Skeleton className="h-8 w-56" />
          <Skeleton className="h-5 w-20" />
        </div>
        <Skeleton className="h-4 w-72 max-w-full" />
      </header>
      <div className="space-y-8" aria-hidden>
        <div className="divide-y overflow-hidden rounded-lg border">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="flex h-10 items-center px-4">
              <Skeleton className="h-4 w-64 max-w-full" />
            </div>
          ))}
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-[60vh] min-h-72 w-full rounded-lg" />
        </div>
      </div>
    </div>
  );
}
