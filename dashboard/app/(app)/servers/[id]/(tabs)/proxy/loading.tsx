import { SectionSkeleton, TilesSkeleton } from "@/components/servers/ServerSkeleton";

/** Shaped like the Proxy tab: four tiles, the routes, the generated configuration. */
export default function Loading() {
  return (
    <div role="status" aria-busy aria-label="Loading the proxy" className="space-y-10">
      <TilesSkeleton />
      <SectionSkeleton rows={4} />
    </div>
  );
}
