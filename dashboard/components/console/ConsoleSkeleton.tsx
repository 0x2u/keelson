import { Skeleton } from "@/components/ui/feedback";

/** The console while it loads: its bar, the lines of the board, the panel at the right. */
export function ConsoleSkeleton() {
  return (
    <div data-console role="status" aria-busy="true" aria-label="Loading the console" className="flex flex-col lg:h-[calc(100dvh-1.75rem)]">
      <div className="flex h-12 items-center gap-3 border-b px-3">
        <Skeleton className="h-5 w-20" />
        <Skeleton className="h-8 w-80 max-w-full" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex-1 space-y-4 bg-surface p-4">
          {Array.from({ length: 12 }, (_, i) => (
            <Skeleton key={i} className="h-4" />
          ))}
        </div>
        <div className="hidden space-y-4 border-l bg-surface p-4 lg:block lg:w-[400px] xl:w-[440px] 2xl:w-[520px]">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-32" />
          <Skeleton className="h-64" />
        </div>
      </div>
    </div>
  );
}
