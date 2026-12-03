import { Skeleton } from "@/components/ui/feedback";

/** Shaped like a project tab: the project's head (icon, eyebrow, title, a line of facts), then a grid of service cards. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading project">
      <div className="mb-8 flex items-start gap-4" aria-hidden>
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2.5">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-3.5 w-72 max-w-[60vw]" />
        </div>
      </div>
      <Skeleton className="mb-3 h-4 w-24" />
      <div className="grid gap-4 lg:grid-cols-2" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="rounded-xl bg-surface shadow-card">
            <div className="flex items-center gap-3 px-5 pt-4 pb-3">
              <Skeleton className="size-8 rounded-lg" />
              <Skeleton className="h-4 w-28" />
              <Skeleton className="ml-auto h-5 w-20 rounded-full" />
            </div>
            <div className="divide-y border-t">
              {[0, 1].map((j) => (
                <div key={j} className="flex items-center gap-3 px-5 py-3.5">
                  <Skeleton className="size-2 rounded-full" />
                  <Skeleton className="h-3.5 w-20" />
                  <Skeleton className="h-5 w-24 rounded-md" />
                  <Skeleton className="ml-auto h-3 w-14" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
