import { WizardPageSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return <WizardPageSkeleton label="Loading add server" fields={2} hero />;
}
