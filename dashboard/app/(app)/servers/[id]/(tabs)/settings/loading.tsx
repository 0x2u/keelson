import { FormCardSkeleton } from "@/components/ServerSkeleton";

/** Shaped like server settings under the tab bar: the agent, connection and services domain cards and the danger zone. */
export default function Loading() {
  return (
    <div className="space-y-10" role="status" aria-busy="true" aria-label="Loading server settings">
      <FormCardSkeleton fields={1} />
      <FormCardSkeleton fields={4} />
      <FormCardSkeleton fields={1} />
      <FormCardSkeleton fields={1} />
    </div>
  );
}
