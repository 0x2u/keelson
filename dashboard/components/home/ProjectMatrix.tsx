import Link from "next/link";
import { FOCUS_RING, INLINE_LINK } from "@/components/layout";
import { RelativeTime } from "@/components/relative-time";
import { StatusDot } from "@/components/status";
import type { HomeMatrix, MatrixCell } from "@/lib/home-core";
import { cn } from "@/lib/utils";

const CAUSE_TONE = { danger: "text-destructive-text", warning: "text-warning-text" } as const;

/** One environment of one project: a dot, what it serves and since when; when it is not fine, the cause in one muted line under it. */
function Cell({ cell, env }: { cell: MatrixCell; env: string }) {
  if (cell.kind === "silent") {
    return (
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <StatusDot tone="muted" />
          <span>Not answering</span>
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {cell.lastSeen === null ? (
            `${cell.server} never answered`
          ) : (
            <>
              {cell.server} answered <RelativeTime at={cell.lastSeen} />
            </>
          )}
        </p>
      </div>
    );
  }
  const { view, version, at, cause } = cell;
  const tone = view.tone === "danger" || view.tone === "warning" ? view.tone : null;
  return (
    <div className="min-w-0">
      <p className="flex min-w-0 items-center gap-1.5">
        <StatusDot tone={view.tone} live={view.live} />
        {version !== null ? (
          <span className="truncate font-mono text-xs" title={version}>
            {version}
          </span>
        ) : (
          <span className="text-muted-foreground">{view.label}</span>
        )}
        {at && version !== null && <RelativeTime at={at} className="shrink-0 text-xs whitespace-nowrap text-muted-foreground" />}
        {cause === null && version !== null && (
          <span className="sr-only">
            {env}: {view.label}
          </span>
        )}
      </p>
      {cause !== null && <p className={cn("text-xs", tone ? CAUSE_TONE[tone] : "text-muted-foreground")}>{cause}</p>}
    </div>
  );
}

/**
 * The projects as rows and the environments that exist as columns. A project that has no such environment leaves the cell
 * empty. On a narrow screen the columns become one line per environment under the project's name.
 */
export function ProjectMatrix({ matrix }: { matrix: HomeMatrix }) {
  const withPreviews = matrix.rows.some((r) => r.previews > 0);
  const cols = `minmax(0,12rem) ${matrix.columns.map(() => "minmax(0,1fr)").join(" ")}${withPreviews ? " 6rem" : ""}`;
  const grid = "md:grid md:grid-cols-[var(--cols)] md:gap-x-6";
  return (
    <div style={{ "--cols": cols } as React.CSSProperties}>
      <div className={cn(grid, "hidden border-t pt-2 pb-1.5 text-xs text-muted-foreground")} aria-hidden>
        <span>Project</span>
        {matrix.columns.map((c) => (
          <span key={c}>{c}</span>
        ))}
        {withPreviews && <span />}
      </div>
      <ul className="divide-y border-y" data-testid="projects" aria-label="Projects">
        {matrix.rows.map((r) => (
          <li key={r.name} data-project={r.name} className={cn(grid, "items-start space-y-1.5 py-2.5 text-sm md:space-y-0")}>
            <div className="min-w-0">
              <Link href={r.href} className={cn(INLINE_LINK, "block truncate")}>
                {r.name}
              </Link>
              <p className="truncate text-xs text-muted-foreground">{r.servers.join(", ")}</p>
            </div>
            {matrix.columns.map((c) => {
              const cell = r.cells[c];
              return cell ? (
                <div key={c} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-3 md:block">
                  <span className="pt-px text-xs text-muted-foreground md:hidden">{c}</span>
                  <Cell cell={cell} env={c} />
                </div>
              ) : (
                <div key={c} className="max-md:hidden" />
              );
            })}
            {withPreviews &&
              (r.previews > 0 ? (
                <Link href={r.previewsHref} className={cn("rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline md:text-right", FOCUS_RING)}>
                  {r.previews} preview{r.previews === 1 ? "" : "s"}
                </Link>
              ) : (
                <div className="max-md:hidden" />
              ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
