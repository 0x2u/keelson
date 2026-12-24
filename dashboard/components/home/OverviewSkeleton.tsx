import { TILE_GRID } from "@/components/home/Tile";
import { Skeleton } from "@/components/ui/feedback";

/** The Overview while it loads: the headline, the projects, the servers and the fold of the day. */
export function OverviewSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading the overview" className="space-y-10">
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-3 w-52 max-w-full" />
      </div>
      {[6, 2].map((tiles) => (
        <div key={tiles} className="space-y-3">
          <Skeleton className="h-4 w-20" />
          <div className={TILE_GRID}>
            {Array.from({ length: tiles }, (_, i) => (
              <Skeleton key={i} className="h-[72px] rounded-xl" />
            ))}
          </div>
        </div>
      ))}
      <Skeleton className="h-[74px] rounded-xl" />
    </div>
  );
}
