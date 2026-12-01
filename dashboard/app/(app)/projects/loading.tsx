import { PageSkeleton } from "@/components/ServerSkeleton";
import { Skeleton } from "@/components/ui/skeleton";

/** Shaped like the projects page: heading with the New project button, then the table of projects (a header row, rows of about 56px). */
export default function Loading() {
  return (
    <PageSkeleton label="Loading projects" breadcrumbs={false} action>
      <Skeleton className="h-52 rounded-lg" />
    </PageSkeleton>
  );
}
