import { Skeleton } from "@/components/ui/feedback";

/** The shape of a configuration editor while it loads: the file at the left, the live check and versions at the right. */
export function ConfigEditorSkeleton() {
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="overflow-hidden rounded-xl bg-surface shadow-card">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-20 rounded-md" />
        </div>
        <div className="space-y-2.5 p-4">
          {[64, 40, 52, 30, 72, 46, 58, 36, 66, 44, 50, 28].map((w, i) => (
            <Skeleton key={i} className="h-3" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
      <div className="grid content-start gap-4">
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  );
}
