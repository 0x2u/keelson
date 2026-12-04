import type { ReactNode } from "react";
import { SettingsNav } from "@/components/settings/SettingsNav";

/** Settings: the dashboard's own pages, with their navigation at the left (a scrolling row on a narrow screen). */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10">
      <SettingsNav />
      <div className="min-w-0">{children}</div>
    </div>
  );
}
