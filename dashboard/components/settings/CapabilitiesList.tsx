import { PageSection } from "@/components/layout";
import { Notice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { capabilityCounts, connectionTypeRows, eventRows, familyGroups, type CapabilityEntry, type FamilyGroup } from "@/lib/capabilities-view-core";
import type { Capabilities } from "@/contract/types";
import { cn } from "@/lib/utils";

/** One entry: an active one reads normally, a planned one is greyed and says so in words (the colour is never the only carrier). */
function Entry({ entry }: { entry: CapabilityEntry }) {
  return (
    <li data-capability={entry.name} data-state={entry.active ? "active" : "planned"} className={cn("flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-center sm:gap-4", !entry.active && "text-muted-foreground opacity-60")}>
      <span className="w-48 shrink-0 font-mono text-sm break-all">{entry.name}</span>
      <span className="min-w-0 flex-1 text-sm">{entry.summary}</span>
      <Badge variant={entry.active ? "success" : "muted"}>{entry.label}</Badge>
    </li>
  );
}

function Family({ group }: { group: FamilyGroup }) {
  return (
    <PageSection id={`family-${group.family}`} title={group.label} action={<span className="text-xs text-muted-foreground">{`${group.active} active, ${group.planned} planned`}</span>}>
      <div data-family={group.family} className="overflow-hidden rounded-xl border">
        <p className="border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">{group.about}</p>
        {group.entries.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">This server registers nothing in this family.</p>
        ) : (
          <ul className="divide-y">
            {group.entries.map((entry) => (
              <Entry key={entry.name} entry={entry} />
            ))}
          </ul>
        )}
      </div>
    </PageSection>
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
    <div className="max-w-4xl space-y-8">
      <Notice tone="info" title="Active and planned">
        {`${counts.active} active, ${counts.planned} planned. Active means the agent runs it today. Planned means reserved: the schema keeps the name so files written for it stay valid later, and the loader refuses it until it is implemented.`}
      </Notice>
      {groups.map((group) => (
        <Family key={group.family} group={group} />
      ))}
      <PageSection id="connection-types" title="Connection types">
        <div className="overflow-hidden rounded-xl border">
          {types.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">This server registers no connection type.</p>
          ) : (
            <Table data-testid="connection-types">
              <TableHeader>
                <TableRow>
                  <TableHead>Type</TableHead>
                  <TableHead>What it is</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Slots</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {types.map((t) => (
                  <TableRow key={t.name} data-connection-type={t.name}>
                    <TableCell className="font-mono">{t.name}</TableCell>
                    <TableCell className="whitespace-normal">{t.summary}</TableCell>
                    <TableCell>{t.scopeLabel}</TableCell>
                    <TableCell className="font-mono text-xs whitespace-normal">{t.slots.join(", ")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </PageSection>
      <PageSection id="notification-events" title="Notification events">
        <ul data-testid="events" className="divide-y overflow-hidden rounded-xl border">
          {events.map((e) => (
            <li key={e.value} className="flex flex-col gap-1 px-4 py-2 sm:flex-row sm:items-center sm:gap-4">
              <span className="w-64 shrink-0 font-mono text-sm break-all">{e.value}</span>
              <span className="text-sm text-muted-foreground">{e.label}</span>
            </li>
          ))}
        </ul>
      </PageSection>
    </div>
  );
}
