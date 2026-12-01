import Link from "next/link";
import { INLINE_LINK, TableCard } from "@/components/layout";
import { StatusBadge } from "@/components/status";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { UsedConnection, UseStatus } from "@/lib/project-view-core";
import type { StatusView } from "@/lib/status-core";

const STATUS: Record<UseStatus, StatusView> = {
  ok: { tone: "success", label: "Ready" },
  database: { tone: "muted", label: "Database of the project" },
  incomplete: { tone: "warning", label: "Incomplete" },
  undefined: { tone: "warning", label: "Not declared" },
  absent: { tone: "danger", label: "Absent from this server" },
};

/** The connections and databases this project's services take, and whether this server holds what they need. The library is under Settings. */
export function UsedConnections({ items, serviceHrefOf }: { items: UsedConnection[]; serviceHrefOf?: (service: string) => string }) {
  if (items.length === 0) {
    return (
      <p className="max-w-prose text-sm text-muted-foreground">
        No connection used. A service says so with <code className="font-mono text-xs">uses:</code> in the project&apos;s file.
      </p>
    );
  }
  return (
    <TableCard>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Connection</TableHead>
            <TableHead>On this server</TableHead>
            <TableHead>Used by</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((c) => (
            <TableRow key={c.name}>
              <TableCell>
                <span className="font-mono text-xs">{c.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">{c.kind}</span>
              </TableCell>
              <TableCell>
                <StatusBadge view={STATUS[c.status]} />
                {c.detail && <p className="mt-0.5 text-xs text-muted-foreground">{c.detail}</p>}
                {c.kind === "connection" && c.status !== "ok" && (
                  <Link href="/settings/connections" className={`${INLINE_LINK} text-xs`}>
                    Open the library
                  </Link>
                )}
              </TableCell>
              <TableCell>
                {c.by.length === 0 ? (
                  <span className="text-muted-foreground">The project</span>
                ) : (
                  c.by.map((s, i) => (
                    <span key={s}>
                      {i > 0 && ", "}
                      {serviceHrefOf ? (
                        <Link href={serviceHrefOf(s)} className={INLINE_LINK}>
                          {s}
                        </Link>
                      ) : (
                        s
                      )}
                    </span>
                  ))
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}
