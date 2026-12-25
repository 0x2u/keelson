import { WithCode } from "@/components/kit/inline-code";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { Section } from "@/components/ui/page";
import type { HostHealth } from "@/contract/types";
import { checkView, groupedChecks, healthSummary } from "@/lib/host-health-core";

/**
 * The machine's own condition, as the agent sees it, by what it protects: what the internet can reach, containers that could
 * take the machine over, the system, its resources. It reads only. What the agent may not read (it runs without root) is said
 * as such, never shown as fine; a note is worth knowing and is not counted.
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
    <Section title="Health" description={`${healthSummary(health)} The agent only reads. It looks again every few minutes, at packages every few hours.`}>
      <Card className="overflow-hidden">
        {groupedChecks(health).map((g, gi) => (
          <div key={g.id} className={gi > 0 ? "border-t" : undefined}>
            <div className="flex items-baseline gap-3 bg-sunken px-4 py-2">
              <h3 className="text-xs font-semibold text-fg">{g.title}</h3>
              <p className="text-xs text-faint">{g.description}</p>
            </div>
            <ul className="divide-y">
              {g.checks.map((c) => (
                <li key={c.id} className="grid gap-1 px-4 py-3 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:gap-4">
                  <div>
                    <StatusBadge view={checkView(c.status)} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">{c.title}</div>
                    <div className="text-[13px] text-muted [overflow-wrap:anywhere]">
                      <WithCode text={c.detail} />
                    </div>
                    {c.fix && (
                      <div className="mt-0.5 text-[13px] text-faint">
                        <WithCode text={c.fix} />
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Card>
    </Section>
  );
}
