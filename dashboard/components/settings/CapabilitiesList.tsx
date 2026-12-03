import { BellIcon } from "lucide-react";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Card, CardHeader, CardList } from "@/components/ui/card";
import { Callout } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { CAPABILITY_STATES } from "@/lib/status-core";
import { capabilityCounts, connectionTypeRows, eventRows, familyGroups, type CapabilityEntry, type FamilyGroup } from "@/lib/capabilities-view-core";
import type { Capabilities } from "@/contract/types";
import { cn } from "@/lib/utils";

/** One entry: an active one reads normally, a planned one is greyed and says so in words (the colour is never the only carrier). */
function Entry({ entry }: { entry: CapabilityEntry }) {
  return (
    <li data-capability={entry.name} data-state={entry.active ? "active" : "planned"} className={cn("flex flex-col gap-1.5 px-5 py-3 sm:flex-row sm:items-center sm:gap-4", !entry.active && "bg-sunken/40")}>
      <span className={cn("shrink-0 font-mono text-[13px] break-all sm:w-52", entry.active ? "text-fg" : "text-faint")}>{entry.name}</span>
      <span className={cn("min-w-0 flex-1 text-[13px]", entry.active ? "text-muted" : "text-faint")}>{entry.summary}</span>
      <StatusBadge view={entry.active ? { tone: "success", label: entry.label } : { tone: CAPABILITY_STATES.R.tone, label: entry.label }} className="self-start sm:self-auto" />
    </li>
  );
}

function Family({ group }: { group: FamilyGroup }) {
  return (
    <Card id={`family-${group.family}`} data-family={group.family} className="scroll-mt-32">
      <CardHeader
        title={group.label}
        description={group.about}
        titleAs="h3"
        actions={
          <span className="flex gap-1.5">
            <Badge tone={group.active > 0 ? "success" : "muted"} className="tabular">
              {group.active} active
            </Badge>
            {group.planned > 0 && (
              <Badge tone="muted" className="tabular">
                {group.planned} planned
              </Badge>
            )}
          </span>
        }
      />
      {group.entries.length === 0 ? (
        <p className="border-t px-5 py-4 text-[13px] text-faint">This server registers nothing in this family.</p>
      ) : (
        <CardList>
          {group.entries.map((entry) => (
            <Entry key={entry.name} entry={entry} />
          ))}
        </CardList>
      )}
    </Card>
  );
}

/**
 * The whole registry of an agent: every family with its entries (planned ones greyed, never hidden), then the connection types
 * and the events a notification channel can be told about.
 */
export function CapabilitiesList({ caps }: { caps: Capabilities }) {
  const groups = familyGroups(caps);
  const counts = capabilityCounts(groups);
  const types = connectionTypeRows(caps);
  const events = eventRows(caps);
  return (
    <div className="space-y-10">
      <Callout tone="info" title={`${counts.active} active, ${counts.planned} planned`}>
        Active means the agent runs it today. Planned means reserved: the schema keeps the name so files written for it stay valid later, and the loader refuses it until it is implemented.
      </Callout>

      <Section id="families" title="Model" description="What a project file can name, family by family.">
        <nav aria-label="Families" className="no-scrollbar -mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {groups.map((g) => (
            <a
              key={g.family}
              href={`#family-${g.family}`}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm bg-raised px-3 text-xs font-medium text-muted shadow-[inset_0_0_0_1px_var(--line)] transition-colors hover:text-fg"
            >
              {g.label}
              <span className="tabular text-faint">{g.entries.length}</span>
            </a>
          ))}
        </nav>
        <div className="grid gap-4">
          {groups.map((group) => (
            <Family key={group.family} group={group} />
          ))}
        </div>
      </Section>

      <Section id="connection-types" title="Connection types" description="What the connections library can hold, and where each goes.">
        <Card>
          {types.length === 0 ? (
            <p className="px-5 py-4 text-[13px] text-faint">This server registers no connection type.</p>
          ) : (
            <Table data-testid="connection-types">
              <THead>
                <TR>
                  <TH>Type</TH>
                  <TH>What it is</TH>
                  <TH>Scope</TH>
                  <TH>Slots</TH>
                </TR>
              </THead>
              <TBody>
                {types.map((t) => (
                  <TR key={t.name} data-connection-type={t.name}>
                    <TD className="font-mono whitespace-nowrap text-fg">
                      <span className="inline-flex items-center gap-2">
                        <ICONS.connection aria-hidden className="size-3.5 text-faint" />
                        {t.name}
                      </span>
                    </TD>
                    <TD className="min-w-56 text-muted">{t.summary}</TD>
                    <TD className="whitespace-nowrap">
                      <Badge tone={t.scope === "dashboard" ? "accent" : "outline"}>{t.scopeLabel}</Badge>
                    </TD>
                    <TD>
                      <span className="flex flex-wrap gap-1">
                        {t.slots.map((s) => (
                          <Badge key={s} tone="muted" className="font-mono">
                            {s}
                          </Badge>
                        ))}
                      </span>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </Section>

      <Section id="notification-events" title="Notification events" description="What a notification channel can be told about.">
        <Card>
          <ul data-testid="events" className="grid sm:grid-cols-2">
            {events.map((e) => (
              <li key={e.value} className="flex min-w-0 items-start gap-3 border-b px-5 py-3 sm:odd:border-r">
                <BellIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-faint" />
                <span className="min-w-0">
                  <span className="block font-mono text-[12.5px] break-all text-fg">{e.value}</span>
                  <span className="block text-xs text-muted">{e.label}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </Section>
    </div>
  );
}
