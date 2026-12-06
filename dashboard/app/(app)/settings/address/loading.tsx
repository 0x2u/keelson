import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading address settings" cards={["h-24", "h-56"]} />;
}
