import { ConfigEditorSkeleton } from "@/components/config/skeletons";
import { Skeleton } from "@/components/ui/feedback";

/** Shaped like the server's configuration: its header, then the editor beside its live check and versions. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading the server's file" className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-3 w-72 max-w-full" />
        </div>
      </div>
      <div className="space-y-3">
        <Skeleton className="h-4 w-40" />
        <ConfigEditorSkeleton />
      </div>
    </div>
  );
}
