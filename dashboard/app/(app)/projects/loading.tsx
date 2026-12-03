import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the projects page: the heading with New project, the search box, a grid of project cards. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading projects">
      <div className="mb-8 flex items-start justify-between gap-4" aria-hidden>
        <div className="space-y-2.5">
          <Skeleton className="h-3 w-14" />
          <Skeleton className="h-7 w-36" />
          <Skeleton className="h-3.5 w-56" />
        </div>
        <Skeleton className="h-9 w-32 rounded-md" />
      </div>
      <Skeleton className="mb-4 h-9 w-full max-w-sm rounded-md" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="rounded-xl bg-surface shadow-card">
            <div className="flex items-start gap-3 px-5 pt-4">
              <Skeleton className="size-9 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-40" />
              </div>
              <Skeleton className="h-5 w-14 rounded-full" />
            </div>
            <div className="flex gap-1.5 px-5 pt-4">
              <Skeleton className="h-6 w-24 rounded-full" />
              <Skeleton className="h-6 w-20 rounded-full" />
            </div>
            <div className="mt-4 flex items-center gap-2 border-t px-5 py-3.5">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="ml-auto h-3 w-16" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
