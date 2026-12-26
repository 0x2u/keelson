import { MayLink } from "@/components/kit/access";
import { StatusText } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Code } from "@/components/ui/code";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { UsedConnection, UseStatus } from "@/lib/project-view-core";
import type { StatusView } from "@/lib/status-core";

const STATUS: Record<UseStatus, StatusView> = {
  ok: { tone: "success", label: "Ready" },
  database: { tone: "muted", label: "Database of the project" },
  service: { tone: "muted", label: "Service of the project" },
  incomplete: { tone: "warning", label: "Incomplete" },
  undefined: { tone: "warning", label: "Not declared" },
  absent: { tone: "danger", label: "Absent from this server" },
};

/** The connections and databases a service takes (`uses:`), and whether this server holds what they need. The library is under Settings. */
export function UsedConnections({ items }: { items: UsedConnection[] }) {
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<ICONS.connection />}
          title="No connection used"
          description={
            <>
              A service takes a connection or a database with <Code>uses:</Code> in the project&apos;s file.
            </>
          }
        />
      </Card>
    );
  }
  return (
    <Card>
      <Table>
        <THead>
          <TR>
            <TH>Connection</TH>
            <TH>On this server</TH>
          </TR>
        </THead>
        <TBody>
          {items.map((c) => (
            <TR key={c.name}>
              <TD>
                <span className="flex items-center gap-2">
                  {c.kind !== "connection" ? <ICONS.database className="size-4 text-faint" aria-hidden /> : <ICONS.connection className="size-4 text-faint" aria-hidden />}
                  <span className="font-mono text-[12.5px] text-fg">{c.name}</span>
                  <span className="text-xs text-faint">{c.kind}</span>
                </span>
              </TD>
              <TD>
                <StatusText view={STATUS[c.status]} />
                {c.detail && <p className="mt-0.5 text-xs text-muted">{c.detail}</p>}
                {c.kind === "connection" && c.status !== "ok" && (
                  <MayLink href="/settings/connections" fallback={null} className="text-xs font-medium text-accent-text underline-offset-4 hover:underline">
                    Open the library
                  </MayLink>
                )}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </Card>
  );
}
