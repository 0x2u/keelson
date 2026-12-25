import type { ReactNode } from "react";
import { ServerHeader } from "@/components/servers/ServerHeader";
import { requireSession } from "@/lib/session";

/**
 * The frame of a server's tabs (Overview, Containers, Proxy, System, Observed, Settings): who it is, whether it answers and
 * which agent it runs. The tabs themselves are in the app's header; an error in a tab keeps this frame.
 */
export default async function ServerTabsLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  await requireSession({ role: "read" });
  const { id } = await params;
  return (
    <>
      <ServerHeader serverId={id} />
      {children}
    </>
  );
}
