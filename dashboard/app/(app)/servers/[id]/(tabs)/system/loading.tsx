import { ChartsSkeleton, SectionSkeleton } from "@/components/servers/ServerSkeleton";

/** Shaped like the System tab: the build queue, the charts, the retention table. */
export default function Loading() {
  return (
    <div role="status" aria-busy aria-label="Loading the system" className="space-y-10">
      <SectionSkeleton rows={1} />
      <ChartsSkeleton />
      <SectionSkeleton rows={5} />
    </div>
  );
}
