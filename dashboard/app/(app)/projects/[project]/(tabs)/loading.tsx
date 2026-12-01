import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like a project page: the header (crumbs, title, one line), the tab bar, a table of services. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading project">
      <div className="mb-8 space-y-2" aria-hidden>
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <Skeleton className="mb-8 h-9 w-full max-w-xl" aria-hidden />
      <Skeleton className="h-52 rounded-lg" aria-hidden />
    </div>
  );
}
