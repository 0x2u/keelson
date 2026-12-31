import type { HostHealth } from "@/contract/types";
import { restartProgressAction } from "@/app/server-restart-actions";
import { ServerRestartCard } from "@/components/servers/ServerRestartCard";
import { Section } from "@/components/ui/page";

/** The restart of the machine: planned, under way, or how the last one went. Nothing on an agent from before it. */
export async function ServerRestartSection({ server, health }: { server: { id: string; name: string; canDeploy: boolean }; health: HostHealth | undefined }) {
  const restart = await restartProgressAction(server.id);
  if (restart === null) return null;
  const needed = health?.checks.some((c) => c.id === "reboot" && (c.status === "warn" || c.status === "critical")) ?? false;
  return (
    <Section id="restart" title="Restart" description="Keelson waits for the work under way, backs up the databases, restarts the machine and checks that every service is back.">
      <ServerRestartCard server={server} initial={restart} needed={needed} />
    </Section>
  );
}
