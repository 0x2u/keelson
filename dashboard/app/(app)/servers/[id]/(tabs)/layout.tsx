import type { ReactNode } from "react";
import { ServerHeader } from "@/components/servers/ServerHeader";

/**
 * The frame of a server's tabs (Overview, Containers, Proxy, System, Observed, Settings): who it is, whether it answers and
 * which agent it runs. The tabs themselves are in the app's header; an error in a tab keeps this frame.
 */
export default async function ServerTabsLayout({ children, params }: { children: ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <ServerHeader serverId={id} />
      {children}
    </>
  );
}
