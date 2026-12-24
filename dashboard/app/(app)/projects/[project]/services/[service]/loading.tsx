import { Skeleton } from "@/components/ui/feedback";

/** Shaped like a service page: crumbs, the header with its actions, the tabs with the environment switch, the facts, the figures, the deployments. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading service">
      <div aria-hidden>
        <Skeleton className="mb-4 h-3.5 w-52" />
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <Skeleton className="size-11 rounded-xl" />
            <div className="space-y-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-7 w-48" />
              <Skeleton className="h-3.5 w-72 max-w-[60vw]" />
            </div>
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-24 rounded-md" />
            <Skeleton className="size-9 rounded-md" />
          </div>
        </div>
        <div className="mb-8 flex items-end justify-between gap-4">
          <Skeleton className="h-8 w-96 max-w-[60vw] rounded-lg" />
          <Skeleton className="h-8 w-44 rounded-lg" />
        </div>
        <div className="space-y-10">
          <Skeleton className="h-20 rounded-xl" />
          <div className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
          <div className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-40 rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
