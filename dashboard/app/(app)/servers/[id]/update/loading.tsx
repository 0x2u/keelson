import { WizardPageSkeleton } from "@/components/servers/ServerSkeleton";

export default function Loading() {
  return <WizardPageSkeleton label="Loading the agent update" fields={4} hero />;
}
