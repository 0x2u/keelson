import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading retention" cards={["h-96", "h-96"]} />;
}
