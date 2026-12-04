import { TableTabSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return <TableTabSkeleton label="Loading the containers" sections={2} rows={4} />;
}
