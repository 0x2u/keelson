import { FormCardSkeleton, PageSkeleton } from "@/components/ServerSkeleton";

/** Shaped like the page: the heading with its action, then one table per type. */
export default function Loading() {
  return (
    <PageSkeleton label="Loading connections" action>
      <div className="grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-6">
        <FormCardSkeleton fields={2} />
        <FormCardSkeleton fields={2} />
      </div>
    </PageSkeleton>
  );
}
