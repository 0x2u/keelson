import { Skeleton } from "@/components/ui/feedback";

/** Shaped like integrations: the heading, the GitHub card, the Cloudflare card, then the folded manual setup. */
export default function Loading() {
  return (
    <div aria-busy aria-label="Loading integrations" className="space-y-8">
      <div className="flex items-center gap-4">
        <Skeleton className="size-11 rounded-xl" />
        <div className="space-y-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-3.5 w-96 max-w-[60vw]" />
        </div>
      </div>
      <div className="space-y-6">
        <Skeleton className="h-80 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-20 rounded-xl" />
      </div>
    </div>
  );
}
