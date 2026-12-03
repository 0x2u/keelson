import { TableTabSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return <TableTabSkeleton label="Loading the observed containers" rows={3} />;
}
