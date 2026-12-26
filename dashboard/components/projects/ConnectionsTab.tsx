import Link from "next/link";
import { Allowed, MayLink } from "@/components/kit/access";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { Section, TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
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

/** The connections and databases this project's services take, and whether this server holds what they need. The library is under Settings. */
export function UsedConnections({ items, serviceHrefOf, server }: { items: UsedConnection[]; serviceHrefOf?: (service: string) => string; server?: string }) {
  const table =
    items.length === 0 ? (
      <EmptyState
        icon={<ICONS.connection />}
        title="No connection used"
        description={
          <>
            A service takes one with <code className="font-mono text-xs">uses:</code> in the project&apos;s file: a bot token, a bucket, a database.
            <Allowed role="admin">
              {" "}
              The library of connections is under <TextLink href="/settings/connections">Settings</TextLink>.
            </Allowed>
          </>
        }
      />
    ) : (
      <Table>
        <THead>
          <TR>
            <TH>Connection</TH>
            <TH>{server ? `On ${server}` : "On this server"}</TH>
            <TH>Used by</TH>
          </TR>
        </THead>
        <TBody>
          {items.map((c) => (
            <TR key={c.name}>
              <TD>
                <span className="flex items-center gap-2.5">
                  {c.kind !== "connection" ? <ICONS.database className="size-4 text-faint" aria-hidden /> : <ICONS.connection className="size-4 text-faint" aria-hidden />}
                  <span className="font-mono text-xs text-fg">{c.name}</span>
                  <span className="text-xs text-faint">{c.kind}</span>
                </span>
              </TD>
              <TD>
                <StatusBadge view={STATUS[c.status]} />
                {(c.detail || (c.kind === "connection" && c.status !== "ok")) && (
                  <p className="mt-1 text-xs text-muted">
                    {c.detail}
                    {c.kind === "connection" && c.status !== "ok" && (
                      <>
                        <MayLink href="/settings/connections" fallback={null} className="font-medium text-accent-text hover:underline">
                          {c.detail && " · "}
                          Open the library
                        </MayLink>
                      </>
                    )}
                  </p>
                )}
              </TD>
              <TD>
                {c.by.length === 0 ? (
                  <span className="text-muted">The project</span>
                ) : (
                  c.by.map((s, i) => (
                    <span key={s}>
                      {i > 0 && ", "}
                      {serviceHrefOf ? (
                        <Link href={serviceHrefOf(s)} className="font-medium text-fg hover:underline hover:underline-offset-4 hover:underline">
                          {s}
                        </Link>
                      ) : (
                        s
                      )}
                    </span>
                  ))
                )}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    );
  return (
    <Section title="Connections used" description={items.length > 0 ? "What the services take from outside their definition, and whether this server holds it in full." : undefined}>
      <Card>{table}</Card>
    </Section>
  );
}
