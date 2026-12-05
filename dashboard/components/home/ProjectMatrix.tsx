import Link from "next/link";
import { Version } from "@/components/deployments/Version";
import { StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import { RowLink } from "@/components/ui/table";
import { RelativeTime } from "@/components/ui/time";
import type { HomeMatrix, HomeRow, MatrixCell } from "@/lib/home-core";
import type { Tone } from "@/lib/status-core";
import { cn } from "@/lib/utils";

const CAUSE: Partial<Record<Tone, string>> = { danger: "text-danger-text", warning: "text-warning-text" };
const RANK: Record<Tone, number> = { danger: 4, warning: 3, info: 2, muted: 1, success: 0 };

/** The tone a project card wears: its worst environment; a server that does not answer is a warning (nothing is known). */
function rowTone(row: HomeRow): Tone {
  let worst: Tone = "success";
  for (const c of Object.values(row.cells)) {
    const tone: Tone = c.kind === "silent" ? "warning" : c.view.tone;
    if (RANK[tone] > RANK[worst]) worst = tone;
  }
  return Object.keys(row.cells).length === 0 ? "muted" : worst;
}

/** One environment of one project: a dot, what it serves and since when; when it is not fine, the cause in one line under it. */
function EnvRow({ env, cell }: { env: string; cell: MatrixCell }) {
  return (
    <li data-env={env} className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3 px-5 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]">
      <span className="truncate pt-0.5 text-[13px] text-muted" title={env}>
        {env}
      </span>
      {cell.kind === "silent" ? (
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[13px] text-fg">
            <StatusDot tone="warning" />
            Not answering
          </p>
          <p className="mt-0.5 truncate text-xs text-muted">
            {cell.lastSeen === null ? (
              `${cell.server} never answered`
            ) : (
              <>
                {cell.server} answered <RelativeTime at={cell.lastSeen} />
              </>
            )}
          </p>
        </div>
      ) : (
        <div className="min-w-0">
          <p className="flex min-w-0 items-center gap-2">
            <StatusDot tone={cell.view.tone} live={cell.view.live} label={cell.view.label} />
            {cell.version !== null ? (
              <span className="relative z-10 inline-flex min-w-0">
                <Version value={cell.version} />
              </span>
            ) : (
              <span className="text-[13px] text-muted">{cell.view.label}</span>
            )}
            {cell.moreVersions > 0 && <span className="shrink-0 text-xs text-muted">+{cell.moreVersions}</span>}
            {cell.at && cell.version !== null && <RelativeTime at={cell.at} className="relative z-10 ml-auto shrink-0 rounded-sm text-xs whitespace-nowrap text-faint outline-none focus-visible:ring-2 focus-visible:ring-accent" />}
          </p>
          {cell.others !== null && <p className="mt-1 text-xs text-faint">and {cell.others}</p>}
          {cell.cause !== null && (
            // Two lines at most, so that cards keep one height; the whole cause is in the tooltip and on the project's page.
            <p title={cell.cause} className={cn("mt-1 line-clamp-2 text-xs leading-5 [overflow-wrap:anywhere]", CAUSE[cell.view.tone] ?? "text-muted")}>
              {cell.cause}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The projects as cards, those with a problem first, each with a row per environment (production, staging, then the others).
 * A project that has previews says how many, linking to Environments. Each card opens its project.
 */
export function ProjectMatrix({ matrix }: { matrix: HomeMatrix }) {
  return (
    <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="projects" aria-label="Projects">
      {matrix.rows.map((r) => {
        const tone = rowTone(r);
        const envs = matrix.columns.filter((c) => r.cells[c] !== undefined);
        return (
          <li key={r.name} data-project={r.name} data-problem={r.problem || undefined}>
            <Card interactive className={cn("flex h-full flex-col", r.problem && "shadow-[0_0_0_1px_color-mix(in_oklab,var(--warning)_35%,transparent)]")}>
              <div className="flex items-start gap-3 px-5 pt-4 pb-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2">
                    <RowLink href={r.href} className="truncate text-[15px]">
                      {r.name}
                    </RowLink>
                    <StatusDot tone={tone} label={r.problem ? "Needs a look" : tone === "success" ? "Fine" : undefined} />
                  </p>
                  <p className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-xs text-faint">
                    <ICONS.server aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">{r.servers.join(", ")}</span>
                  </p>
                </div>
                {r.previews > 0 && (
                  <Link
                    href={r.previewsHref}
                    className="relative z-10 inline-flex h-6 shrink-0 items-center gap-1 rounded-sm bg-raised px-2 text-xs text-muted shadow-[inset_0_0_0_1px_var(--line)] transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <ICONS.preview aria-hidden className="size-3" />
                    {r.previews} preview{r.previews === 1 ? "" : "s"}
                  </Link>
                )}
              </div>
              {envs.length === 0 ? (
                <p className="border-t px-5 py-3 text-[13px] text-muted">No environment yet.</p>
              ) : (
                <ul className="divide-y border-t" aria-label={`Environments of ${r.name}`}>
                  {envs.map((env) => (
                    <EnvRow key={env} env={env} cell={r.cells[env]} />
                  ))}
                </ul>
              )}
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
