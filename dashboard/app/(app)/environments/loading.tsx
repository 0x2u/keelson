import { PageSkeleton } from "@/components/ServerSkeleton";
import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the environments page: heading, then the version matrix. */
export default function Loading() {
  return (
    <PageSkeleton label="Loading environments" breadcrumbs={false}>
      <Skeleton className="h-52 rounded-lg" />
    </PageSkeleton>
  );
}
