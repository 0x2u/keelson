import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like a service page: the header, the tabs with the environment, then the sections (a list of facts, a list of deployments). */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading service">
      <div className="mb-8 space-y-2" aria-hidden>
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-40" />
      </div>
      <div className="mb-8 flex items-center justify-between border-b pb-2" aria-hidden>
        <Skeleton className="h-5 w-44" />
        <Skeleton className="h-5 w-24" />
      </div>
      <div className="space-y-10" aria-hidden>
        <div className="space-y-3">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-60 rounded-lg" />
        </div>
        <div className="space-y-3">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-36 rounded-lg" />
        </div>
      </div>
    </div>
  );
}
