import { TableTabSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return <TableTabSkeleton label="Loading the images" rows={4} />;
}
