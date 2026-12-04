import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading backup settings" cards={["h-28", "h-20", "h-44"]} />;
}
