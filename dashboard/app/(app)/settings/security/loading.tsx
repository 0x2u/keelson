import { SettingsPageSkeleton } from "@/components/settings/SettingsSkeleton";

export default function Loading() {
  return <SettingsPageSkeleton label="Loading security settings" cards={["h-28", "h-28", "h-28", "h-56"]} />;
}
