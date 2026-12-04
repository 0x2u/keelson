import type { LucideIcon } from "lucide-react";
import { ICONS } from "@/components/ui/icons";
import type { FeedKind } from "@/lib/activity-core";

/** The icon of each kind of Activity event, in the filters and on the timeline. */
export const KIND_ICONS: Record<FeedKind, LucideIcon> = {
  deployment: ICONS.deployment,
  job: ICONS.job,
  backup: ICONS.backup,
  alert: ICONS.notification,
  change: ICONS.config,
  security: ICONS.security,
};

/** What each kind is called on one row (for assistive technology: the icon says it to the eye). */
export const KIND_LABEL: Record<FeedKind, string> = {
  deployment: "Deployment",
  job: "Job",
  backup: "Backup",
  alert: "Alert",
  change: "Configuration change",
  security: "Security",
};
