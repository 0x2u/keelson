"use client";

import { ChevronLeftIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, KeyRoundIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";
import { exploreRowsAction } from "@/app/database-actions";
import { ActionError } from "@/components/kit/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/code";
import { EmptyState } from "@/components/ui/feedback";
import { Input, Segmented, Select } from "@/components/ui/form";
import { ICONS } from "@/components/ui/icons";
import type { ExploreFilter, ExploreRows, ExploreRowsRequest, ExploreTable, FilterOp, Ref } from "@/contract/types";
import { cellView, rowsText, searchTables, tableLabel } from "@/lib/database-explore-core";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";

const PAGE = 50;

/**
 * The tables of a database and the rows of the one picked, read a page at a time through the agent (read-only). A filter
 * is one column compared with one value; the columns that look like secrets stay hidden until revealed, which needs the
 * unlock and is written to both audit logs.
 */
export function DatabaseExplorer({ serverId, dbRef, tables, capped }: { serverId: string; dbRef: Ref; tables: ExploreTable[]; capped: boolean }) {
  const [search, setSearch] = useState("");
  const [request, setRequest] = useState<ExploreRowsRequest | null>(tables[0] ? { schema: tables[0].schema, table: tables[0].name, limit: PAGE } : null);
  const [page, setPage] = useState<ExploreRows | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const shown = searchTables(tables, search);

  // Each request is read once; an answer that comes back after a newer request was made is dropped.
  const latest = useRef(0);
  useEffect(() => {
    if (!request) return;
    const n = ++latest.current;
    start(async () => {
      const r = await exploreRowsAction(serverId, dbRef, request);
      if (n !== latest.current) return;
      if (r.ok) {
        setPage(r.value);
        setError(null);
      } else {
        setError(r.error);
      }
    });
  }, [serverId, dbRef, request]);

  const pick = (t: ExploreTable) => setRequest({ schema: t.schema, table: t.name, limit: PAGE });
  const selected = request ? tables.find((t) => t.schema === request.schema && t.name === request.table) : undefined;

  return (
    <div className="grid min-h-[28rem] overflow-hidden rounded-xl bg-surface shadow-card lg:grid-cols-[16rem_minmax(0,1fr)]">
      <aside className="flex flex-col border-b border-line lg:border-r lg:border-b-0">
        <label className="relative block border-b border-line p-2">
          <span className="sr-only">Search the tables</span>
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={`${tables.length} ${tables.length === 1 ? "table" : "tables"}`} className="pl-8" />
        </label>
        <ul className="max-h-[32rem] flex-1 overflow-y-auto p-1">
          {shown.map((t) => {
            const active = selected === t;
            return (
              <li key={`${t.schema}.${t.name}`}>
                <button
                  type="button"
                  onClick={() => pick(t)}
                  aria-current={active ? "true" : undefined}
                  className={cn("flex w-full items-baseline justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-accent", active ? "bg-accent/12 text-fg" : "text-muted hover:bg-sunken hover:text-fg")}
                >
                  <span className="min-w-0 truncate font-mono">{tableLabel(t)}</span>
                  <span className="shrink-0 text-[11px] text-faint tabular">{rowsText(t)}</span>
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="px-2.5 py-2 text-[13px] text-muted">No table matches.</li>}
        </ul>
        {capped && <p className="border-t border-line p-2 text-[11px] text-muted">Only the 1,000 biggest tables are listed.</p>}
      </aside>

      <div className="min-w-0">
        {!request || !selected ? (
          <EmptyState icon={<ICONS.database />} title="No table" description="The role this database is read with sees no table it may read." />
        ) : (
          <TableView key={`${selected.schema}.${selected.name}`} table={selected} request={request} page={page && page.table === selected.name && page.schema === (request.schema ?? page.schema) ? page : null} pending={pending} error={error} onRequest={setRequest} />
        )}
      </div>
    </div>
  );
}

function TableView({ table, request, page, pending, error, onRequest }: { table: ExploreTable; request: ExploreRowsRequest; page: ExploreRows | null; pending: boolean; error: string | null; onRequest: (r: ExploreRowsRequest) => void }) {
  const columns = page?.columns ?? [];
  const sensitive = columns.filter((c) => c.sensitive);
  const offset = request.offset ?? 0;
  const go = (over: Partial<ExploreRowsRequest>) => onRequest({ ...request, ...over });

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate font-mono text-[15px] font-semibold text-fg">{tableLabel(table)}</h3>
          <p className="text-xs text-muted tabular">
            {rowsText(table)} rows{table.size_bytes !== undefined && ` · ${formatBytes(table.size_bytes)}`} · {table.indexes} {table.indexes === 1 ? "index" : "indexes"}
            {page && page.order_by.length > 0 && ` · ordered by ${page.order_by.join(", ")}`}
          </p>
        </div>
        {sensitive.length > 0 && (
          <Button size="sm" variant="secondary" onClick={() => go({ reveal: !request.reveal, offset: 0 })} disabled={pending} title={sensitive.map((c) => c.name).join(", ")}>
            {request.reveal ? <EyeOffIcon /> : <EyeIcon />}
            {request.reveal ? "Hide" : "Reveal"} {sensitive.length} hidden {sensitive.length === 1 ? "column" : "columns"}
          </Button>
        )}
      </header>

      {columns.length > 0 && (
        <FilterBar
          // The key first in the table, but rarely what one searches by: the first other column is offered first.
          columns={[...columns.filter((c) => !c.primary_key), ...columns.filter((c) => c.primary_key)].filter((c) => !c.binary && (!c.sensitive || request.reveal)).map((c) => c.name)}
          filter={request.filter}
          onApply={(filter) => go({ filter, offset: 0 })}
        />
      )}

      {error && <ActionError error={error} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3" />}

      <div className={cn("relative max-h-[34rem] flex-1 overflow-auto transition-opacity", pending && "opacity-60")} aria-busy={pending}>
        {!page ? (
          <p className="p-4 text-[13px] text-muted">{pending ? "Reading…" : ""}</p>
        ) : page.rows.length === 0 ? (
          <EmptyState icon={<ICONS.database />} title={request.filter ? "No row matches" : "No row"} description={request.filter ? "Change or clear the filter." : "The table is empty."} />
        ) : (
          <table className="w-max min-w-full border-separate border-spacing-0 text-[13px]">
            <thead className="sticky top-0 z-10 bg-surface">
              <tr>
                {page.columns.map((c) => (
                  <th key={c.name} scope="col" className="border-b border-line px-3 py-2 text-left align-bottom font-medium whitespace-nowrap text-fg">
                    <span className="flex items-center gap-1.5">
                      {c.primary_key && <KeyRoundIcon aria-label="primary key" className="size-3.5 text-accent-text" />}
                      <span className="font-mono">{c.name}</span>
                      {c.sensitive && !page.revealed && <EyeOffIcon aria-label="hidden" className="size-3.5 text-faint" />}
                    </span>
                    <span className="block text-[11px] font-normal text-faint">
                      {c.type}
                      {c.nullable ? "" : " · not null"}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row, i) => (
                <tr key={offset + i} className="hover:bg-sunken/60">
                  {row.map((cell, j) => {
                    const v = cellView(cell);
                    return (
                      <td key={page.columns[j].name} title={v.title} className="group max-w-[24rem] border-b border-line/60 px-3 py-1.5 align-top">
                        <span className="flex items-start gap-1">
                          <span className={cn("min-w-0 truncate", v.tone === "value" ? "font-mono text-fg" : "text-faint italic")}>{v.text}</span>
                          {cell.truncated && (
                            <Badge tone="muted" className="shrink-0">
                              cut
                            </Badge>
                          )}
                          {v.tone === "value" && <CopyButton value={v.text} label={`Copy ${page.columns[j].name}`} className="shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" />}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {page && (
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-xs text-muted">
          <span className="tabular">{page.rows.length === 0 ? "No row" : `Rows ${(offset + 1).toLocaleString("en-US")}–${(offset + page.rows.length).toLocaleString("en-US")}`}</span>
          <span className="flex gap-1.5">
            <Button size="sm" variant="ghost" disabled={pending || offset === 0} onClick={() => go({ offset: Math.max(0, offset - PAGE) })}>
              <ChevronLeftIcon /> Previous
            </Button>
            <Button size="sm" variant="ghost" disabled={pending || !page.more} onClick={() => go({ offset: offset + PAGE })}>
              Next <ChevronRightIcon />
            </Button>
          </span>
        </footer>
      )}
    </div>
  );
}

const OPS: readonly { value: FilterOp; label: string }[] = [
  { value: "contains", label: "contains" },
  { value: "equals", label: "is" },
];

function FilterBar({ columns, filter, onApply }: { columns: string[]; filter?: ExploreFilter; onApply: (f: ExploreFilter | undefined) => void }) {
  const [column, setColumn] = useState(filter?.column ?? columns[0] ?? "");
  const [op, setOp] = useState<FilterOp>(filter?.op ?? "contains");
  const [value, setValue] = useState(filter?.value ?? "");
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(value === "" ? undefined : { column, op, value });
      }}
    >
      <Select aria-label="Column" value={column} onValueChange={setColumn} options={columns.map((c) => ({ value: c, label: c }))} className="w-44 font-mono" />
      <Segmented label="Comparison" value={op} onChange={setOp} options={OPS} size="xs" />
      <Input aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Value" className="w-56 font-mono" />
      <Button type="submit" size="sm" variant="secondary">
        Filter
      </Button>
      {filter && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            setValue("");
            onApply(undefined);
          }}
        >
          <XIcon /> Clear
        </Button>
      )}
    </form>
  );
}
