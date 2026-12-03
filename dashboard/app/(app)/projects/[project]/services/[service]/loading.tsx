import { Skeleton } from "@/components/ui/feedback";

/** Shaped like a service page: crumbs, the header with its actions, the tabs with the environment switch, the serving card, the deployments. */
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
        <div className="mb-8 flex items-end justify-between gap-4 border-b pb-2.5">
          <div className="flex gap-6">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-24" />
          </div>
          <Skeleton className="h-8 w-44 rounded-lg" />
        </div>
        <div className="space-y-10">
          <div className="space-y-3">
            <Skeleton className="h-4 w-20" />
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
              <Skeleton className="h-44 rounded-xl" />
              <Skeleton className="h-44 rounded-xl max-lg:hidden" />
            </div>
          </div>
          <div className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-56 rounded-xl" />
          </div>
        </div>
      </div>
    </div>
  );
}
