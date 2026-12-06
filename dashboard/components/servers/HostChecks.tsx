import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import type { HostHealth } from "@/contract/types";
import { checkView, healthSummary, sortedChecks } from "@/lib/host-health-core";

/**
 * The machine's own condition, as the agent sees it: updates and restarts waiting, SSH, the firewall, space. It reads only.
 * What the agent may not read (it runs without root) is said as such, never shown as fine.
 */
export function HostChecks({ health }: { health: HostHealth | undefined }) {
  if (health === undefined) {
    return (
      <Section title="Health">
        <Callout tone="muted">This agent does not report the condition of the machine yet. Update it to see it here.</Callout>
      </Section>
    );
  }
  return (
    <Section title="Health" description={`${healthSummary(health)} Looked at ${new Date(health.checked_at).toLocaleString()}; the agent only reads, and renews this every few minutes.`}>
      <Card>
        <ul className="divide-y divide-border">
          {sortedChecks(health).map((c) => (
            <li key={c.id} className="grid gap-1 px-5 py-3 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
              <div>
                <StatusBadge view={checkView(c.status)} />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-medium text-fg">{c.title}</div>
                <div className="text-[13px] text-muted">{c.detail}</div>
                {c.fix && <div className="mt-0.5 text-[13px] text-faint">{c.fix}</div>}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </Section>
  );
}
