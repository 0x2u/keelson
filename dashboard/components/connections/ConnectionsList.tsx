"use client";

import { useState } from "react";
import { ConnectionDialog } from "@/components/connections/ConnectionDialog";
import { DeleteConnectionDialog } from "@/components/connections/DeleteConnectionDialog";
import { ServerStateBadge } from "@/components/connections/ServerStateBadge";
import { ServersDialog } from "@/components/connections/ServersDialog";
import { TestConnectionButton } from "@/components/connections/TestConnectionButton";
import { RelativeTime } from "@/components/relative-time";
import { EmptyState, Notice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { describeTest, type ConnectionRow, type ConnectionsPage } from "@/lib/connections-core";
import { ICONS } from "@/lib/icons";

type Dialog = { kind: "create" } | { kind: "edit" | "servers" | "delete"; ref: string };

/** The library of connections, by type: what each is used by, which servers hold it and whether they hold the current secrets, and its last test. */
export function ConnectionsList({ page }: { page: ConnectionsPage }) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const row = dialog && dialog.kind !== "create" ? page.rows.find((r) => r.ref === dialog.ref) : undefined;
  const typeOf = (name: string) => page.types.find((t) => t.name === name);
  const close = () => setDialog(null);
  const rowType = row ? typeOf(row.type) : undefined;
  const groups = [...new Set(page.rows.map((r) => r.type))].map((type) => [type, page.rows.filter((r) => r.type === type)] as const);

  return (
    <div className="grid gap-8">
      {page.types.length === 0 && (
        <Notice tone="warning" title="No connection types yet">
          The list of types comes from a server&apos;s agent, and no server answers now. Connections are shown below; adding or editing one needs a server that answers.
        </Notice>
      )}

      <div className="flex justify-end">
        <Button type="button" disabled={page.types.length === 0} onClick={() => setDialog({ kind: "create" })}>
          <ICONS.add aria-hidden />
          Add connection
        </Button>
      </div>

      {page.rows.length === 0 ? (
        <EmptyState icon={ICONS.connection} title="No connections yet" bordered>
          A connection is a bot, a webhook, a backup bucket, a registry, GitHub or Cloudflare, added once and used wherever it is needed.
        </EmptyState>
      ) : (
        groups.map(([type, rows]) => (
          <section key={type} aria-labelledby={`type-${type}`} className="grid gap-3">
            <div>
              <h2 id={`type-${type}`} className="text-base font-semibold">
                {type}
              </h2>
              <p className="text-sm text-muted-foreground">{rows[0].summary}</p>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Used by</TableHead>
                  <TableHead>Servers</TableHead>
                  <TableHead>Last test</TableHead>
                  <TableHead className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <Row key={r.ref} row={r} editable={typeOf(r.type) !== undefined} onOpen={(kind) => setDialog({ kind, ref: r.ref })} />
                ))}
              </TableBody>
            </Table>
          </section>
        ))
      )}

      {page.foreign.length > 0 && (
        <section aria-labelledby="foreign" className="grid gap-3">
          <div>
            <h2 id="foreign" className="text-base font-semibold">
              Only on servers
            </h2>
            <p className="text-sm text-muted-foreground">Held by a server and not in this library (written from the command line, or before this dashboard). Their secrets cannot be read back, so they cannot be edited here.</p>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Used by</TableHead>
                <TableHead>Servers</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.foreign.map((f) => (
                <TableRow key={f.ref}>
                  <TableCell className="font-mono text-xs">{f.ref}</TableCell>
                  <TableCell>{f.usedBy.length === 0 ? <span className="text-muted-foreground">Nothing</span> : f.usedBy.map((u) => u.label).join(", ")}</TableCell>
                  <TableCell>{f.servers.map((s) => s.name).join(", ")}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}

      {dialog?.kind === "create" && <ConnectionDialog mode="create" types={page.types} servers={page.servers} github={page.github} onClose={close} />}
      {dialog?.kind === "edit" && row && rowType && <ConnectionDialog mode="edit" type={rowType} row={row} onClose={close} />}
      {dialog?.kind === "servers" && row && <ServersDialog row={row} servers={page.servers} onClose={close} />}
      {dialog?.kind === "delete" && row && <DeleteConnectionDialog row={row} onClose={close} />}
    </div>
  );
}

function Row({ row, editable, onOpen }: { row: ConnectionRow; editable: boolean; onOpen: (kind: "edit" | "servers" | "delete") => void }) {
  return (
    <TableRow>
      <TableCell>
        <div className="font-mono text-xs">{row.ref}</div>
        {row.missing.length > 0 && (
          <Badge variant="warning" className="mt-1">
            Missing {row.missing.join(", ")}
          </Badge>
        )}
      </TableCell>
      <TableCell>
        {row.usedBy.length === 0 ? (
          <span className="text-muted-foreground">Nothing</span>
        ) : (
          <ul className="grid gap-0.5 text-sm">
            {row.usedBy.slice(0, 3).map((u) => (
              <li key={`${u.serverId}:${u.label}`}>
                {u.label} <span className="text-muted-foreground">on {u.serverName}</span>
              </li>
            ))}
            {row.usedBy.length > 3 && <li className="text-muted-foreground">and {row.usedBy.length - 3} more</li>}
          </ul>
        )}
      </TableCell>
      <TableCell>
        {row.scope === "dashboard" ? (
          <span className="text-muted-foreground">Used by the dashboard</span>
        ) : row.servers.length === 0 ? (
          <span className="text-muted-foreground">Not on any server</span>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {row.servers.map((s) => (
              <ServerStateBadge key={s.id} name={s.name} state={s.state} />
            ))}
          </div>
        )}
      </TableCell>
      <TableCell>
        <span>{describeTest(row.lastTest)}</span>
        {row.lastTest && (
          <span className="ml-1 text-muted-foreground">
            <RelativeTime at={row.lastTest.at} />
          </span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex justify-end gap-1">
          {row.testable && <TestConnectionButton type={row.type} name={row.name} />}
          {row.scope === "agent" && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpen("servers")}>
              Servers
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" disabled={!editable} onClick={() => onOpen("edit")}>
            Edit
          </Button>
          <Button type="button" variant="ghost" size="sm" aria-label={`Delete ${row.ref}`} onClick={() => onOpen("delete")}>
            <ICONS.remove aria-hidden />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}
