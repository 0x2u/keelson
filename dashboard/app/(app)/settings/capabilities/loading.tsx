import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading capabilities" cards={["h-16", "h-48", "h-36", "h-48"]} />;
}
