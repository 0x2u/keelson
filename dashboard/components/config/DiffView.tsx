"use client";

import { diffLines } from "diff";
import { useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";

type LineKind = "same" | "add" | "del";

interface LineRow {
  kind: LineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

type Row = LineRow | { kind: "skip"; count: number };

interface Diff {
  rows: Row[];
  added: number;
  removed: number;
}

/** Unchanged lines kept on each side of a change. */
const CONTEXT = 3;

function linesOf(value: string): string[] {
  const lines = value.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** Line by line changes from `before` to `after`, with long unchanged runs folded into one skip row. */
function computeDiff(before: string, after: string): Diff {
  const flat: LineRow[] = [];
  let oldNo = 1;
  let newNo = 1;
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    for (const text of linesOf(part.value)) {
      if (part.added) {
        flat.push({ kind: "add", oldNo: null, newNo: newNo++, text });
        added++;
      } else if (part.removed) {
        flat.push({ kind: "del", oldNo: oldNo++, newNo: null, text });
        removed++;
      } else {
        flat.push({ kind: "same", oldNo: oldNo++, newNo: newNo++, text });
      }
    }
  }

  const near = new Array<boolean>(flat.length).fill(false);
  flat.forEach((row, i) => {
    if (row.kind === "same") return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(flat.length - 1, i + CONTEXT); j++) near[j] = true;
  });

  const rows: Row[] = [];
  let hidden: LineRow[] = [];
  const flush = () => {
    // Folding one or two lines would take more room than showing them.
    if (hidden.length > 2) rows.push({ kind: "skip", count: hidden.length });
    else rows.push(...hidden);
    hidden = [];
  };
  flat.forEach((row, i) => {
    if (near[i]) {
      flush();
      rows.push(row);
    } else {
      hidden.push(row);
    }
  });
  flush();
  return { rows, added, removed };
}

const ROW: Record<LineKind, string> = { same: "", add: "bg-success-soft", del: "bg-danger-soft" };

const MARKER: Record<LineKind, { symbol: string; label: string; className: string }> = {
  same: { symbol: "", label: "", className: "" },
  add: { symbol: "+", label: "Added: ", className: "text-success-text" },
  del: { symbol: "\u2212", label: "Removed: ", className: "text-danger-text" },
};

/**
 * A unified diff of two texts: added and removed lines with their numbers in the gutter and a +/− marker (colour is never the
 * only signal), long unchanged stretches folded.
 */
export function DiffView({ before, after, identical = "No changes.", className }: { before: string; after: string; /** Shown when the texts are the same. */ identical?: ReactNode; className?: string }) {
  const { rows, added, removed } = useMemo(() => computeDiff(before, after), [before, after]);

  if (added === 0 && removed === 0) return <p className="text-[13px] text-muted">{identical}</p>;

  return (
    <div className="grid gap-2">
      <p className="flex items-center gap-3 text-xs font-medium tabular">
        <span className="text-success-text">+{added} added</span>
        <span className="text-danger-text">−{removed} removed</span>
      </p>
      <div className={cn("overflow-auto rounded-xl bg-sunken shadow-[inset_0_0_0_1px_var(--line-strong)]", className)}>
        <table className="w-full border-collapse font-mono text-xs leading-5">
          <caption className="sr-only">Changed lines</caption>
          <tbody>
            {rows.map((row, i) =>
              row.kind === "skip" ? (
                <tr key={i}>
                  <td colSpan={4} className="bg-raised/60 px-3 py-1 text-center font-sans text-faint">
                    {row.count} unchanged {row.count === 1 ? "line" : "lines"}
                  </td>
                </tr>
              ) : (
                <tr key={i} className={ROW[row.kind]}>
                  <td className="w-10 min-w-10 px-2 text-right align-top text-faint tabular select-none">{row.oldNo}</td>
                  <td className="w-10 min-w-10 border-r px-2 text-right align-top text-faint tabular select-none">{row.newNo}</td>
                  <td className={cn("w-5 px-1 text-center align-top select-none", MARKER[row.kind].className)}>
                    <span aria-hidden>{MARKER[row.kind].symbol}</span>
                  </td>
                  <td className="px-2 align-top break-all whitespace-pre-wrap text-fg">
                    <span className="sr-only">{MARKER[row.kind].label}</span>
                    {row.text}
                  </td>
                </tr>
              ),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
