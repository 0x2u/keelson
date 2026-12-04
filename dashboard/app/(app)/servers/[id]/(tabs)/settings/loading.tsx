import { FormCardSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return (
    <div aria-busy aria-label="Loading the server's settings" className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
      <div className="grid gap-6">
        <FormCardSkeleton fields={2} />
        <FormCardSkeleton fields={4} />
      </div>
      <FormCardSkeleton fields={1} />
    </div>
  );
}
