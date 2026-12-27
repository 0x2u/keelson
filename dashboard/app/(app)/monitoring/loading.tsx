import { Skeleton } from "@/components/ui/feedback";

export default function Loading() {
  return (
    <div aria-busy aria-label="Loading monitoring" className="space-y-5">
      <Skeleton className="h-8 w-full" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-52 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
