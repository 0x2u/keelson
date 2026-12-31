import { Skeleton } from "@/components/ui/feedback";

export default function Loading() {
  return (
    <div data-wide aria-busy aria-label="Loading monitoring" className="space-y-5">
      <Skeleton className="h-8 w-full" />
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 wide:grid-cols-4 ultra:grid-cols-5">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-96 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
