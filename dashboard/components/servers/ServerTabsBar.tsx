import { ServerTabs, type ServerTabView } from "@/components/servers/ServerTabs";
import { attentionItems } from "@/lib/attention-core";
import { serverTabs } from "@/lib/nav-core";
import { serverSnapshot } from "@/lib/server-data";
import { PROXY_STATES } from "@/lib/status-core";

/** The tab bar with what the agent said: how many containers are observed, and a dot on the Proxy tab while the proxy is out of sync. */
export async function ServerTabsBar({ serverId, machine }: { serverId: string; machine: boolean }) {
  const snapshot = await serverSnapshot(serverId);
  const proxyItems = attentionItems([snapshot]).filter((i) => i.kind === "proxy");
  const tabs = serverTabs(serverId, machine).map((tab): ServerTabView => {
    if (tab.id === "observed" && snapshot.reach === "up") return { ...tab, count: snapshot.observed.length };
    if (tab.id === "proxy" && proxyItems.length > 0) return { ...tab, attention: PROXY_STATES.drift };
    return tab;
  });
  return <ServerTabs serverId={serverId} tabs={tabs} />;
}
