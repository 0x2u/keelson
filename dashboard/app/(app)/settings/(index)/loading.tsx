import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading settings" grid cards={["h-40", "h-40", "h-40", "h-40", "h-40", "h-40"]} />;
}
