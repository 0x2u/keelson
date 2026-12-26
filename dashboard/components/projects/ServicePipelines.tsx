import { ChevronDownIcon, ChevronRightIcon, PencilIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Version } from "@/components/deployments/Version";
import { KIND_LABEL } from "@/components/projects/project-model";
import { StageEditButton, type EditableStage } from "@/components/projects/StageEditor";
import { Badge, StatusDot } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { RelativeTime } from "@/components/ui/time";
import type { StepPlan } from "@/contract/types";
import { projectTabHref } from "@/lib/nav-core";
import type { ServicePipeline, Stage } from "@/lib/project-pipeline-core";
import { DEFAULT_ENVIRONMENT } from "@/lib/projects-core";
import type { ServiceSource } from "@/lib/stage-edit-core";
import { cn } from "@/lib/utils";

/** What the stages' forms need: where to save, the file's hash, and each service as the file writes it. */
export interface PipelineEdit {
  serverId: string;
  project: string;
  baseHash: string;
  sourceOf: (p: ServicePipeline) => ServiceSource | undefined;
}

const EDITABLE: Partial<Record<Stage["key"], EditableStage>> = { trigger: "trigger", build: "build", rollout: "rollout" };

/**
 * The services, one line each per environment: the state, what serves and where, and what `container` puts at its end (what the
 * container takes, its log and its menu). A line opens on the pipeline of the service:
 * its stages side by side as the file sets them up (what starts it, where and with what it builds, the steps around the roll
 * out, the hosts it serves), each closed by how it went the last time, which opens that job of that run. With `edit`, a pencil on a stage opens its form; the one of
 * Live opens the Routes tab on the routes of the service (on the form of a new one when it has none).
 */
export function ServicePipelines({ pipelines, hrefOf, editHref, edit, container }: { pipelines: readonly ServicePipeline[]; container: (p: ServicePipeline) => ReactNode; hrefOf: (p: ServicePipeline) => string; editHref: (line?: number) => string; edit?: PipelineEdit }) {
  return (
    <Card className="divide-y overflow-hidden">
      {pipelines.map((p) => {
        const live = p.stages.find((s) => s.key === "live");
        const host = live?.hosts[0];
        const source = edit?.sourceOf(p);
        const pencil = (key: Stage["key"]): ReactNode => {
          // When a job runs is in the job's own form.
          if (key === "live" && p.kind === "job") return undefined;
          if (edit && key === "live") {
            return (
              <Button asChild variant="ghost" size="icon-xs">
                <Link href={`${projectTabHref(edit.project, "routes")}?${new URLSearchParams({ server: edit.serverId, service: p.service, env: p.env })}`} aria-label={`Edit the routes of ${p.service}`} title="Edit the routes">
                  <PencilIcon />
                </Link>
              </Button>
            );
          }
          const stage = EDITABLE[key];
          return edit && source && stage ? <StageEditButton serverId={edit.serverId} project={edit.project} baseHash={edit.baseHash} stage={stage} source={source} /> : undefined;
        };
        return (
          <details key={`${p.service}@${p.env}`} data-service={p.service} className="group/service">
            <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-2.5 transition-colors outline-none select-none hover:bg-sunken focus-visible:bg-raised [&::-webkit-details-marker]:hidden">
              {live?.last?.view && <StatusDot tone={live.last.view.tone} live={live.last.view.live} label={live.last.view.label} />}
              <Link href={hrefOf(p)} className="truncate rounded-sm text-[13px] font-medium text-fg hover:underline hover:underline-offset-4">
                {p.service}
              </Link>
              {p.env !== DEFAULT_ENVIRONMENT && <Badge>{p.env}</Badge>}
              {host && (
                <a href={`https://${host}`} target="_blank" rel="noreferrer" className="min-w-0 truncate rounded-sm text-[13px] text-muted hover:text-fg hover:underline max-sm:hidden">
                  {host}
                </a>
              )}
              <span className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
                {p.version && <Version value={p.version} />}
                {container(p)}
                <span className="inline-flex items-center gap-1 text-xs text-faint">
                  <span className="max-sm:sr-only">Pipeline</span>
                  <ChevronDownIcon aria-hidden className="size-4 transition-transform group-open/service:rotate-180" />
                </span>
              </span>
            </summary>
            <div className="px-4 pt-1 pb-4">
              <ol aria-label={`Pipeline of ${p.service} in ${p.env}`} className="flex flex-col items-stretch gap-2 lg:flex-row">
                {p.stages.map((s, i) => (
                  <li key={s.key} className="flex min-w-0 flex-1 flex-col items-stretch gap-2 lg:flex-row">
                    {i > 0 && <ChevronRightIcon aria-hidden className="mx-auto size-4 shrink-0 rotate-90 self-center text-faint lg:rotate-0" />}
                    <StageBox stage={s} edit={pencil(s.key)} />
                  </li>
                ))}
              </ol>
              <p className="mt-3 flex items-center justify-between gap-3 text-[13px] text-muted">
                {KIND_LABEL[p.kind]} in {p.env}
                <Link href={editHref(p.line)} className="inline-flex items-center gap-1.5 rounded-sm hover:text-fg">
                  <PencilIcon className="size-3.5" aria-hidden />
                  Edit in the file
                </Link>
              </p>
            </div>
          </details>
        );
      })}
    </Card>
  );
}

function StageBox({ stage: s, edit }: { stage: Stage; edit?: ReactNode }) {
  return (
    <div data-stage={s.key} className="flex min-w-0 flex-1 flex-col rounded-lg bg-sunken/60 shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="space-y-1.5 px-3 pt-2.5 pb-3">
        <p className="flex items-baseline justify-between gap-2">
          <span className="flex items-center gap-1 text-[13px] font-medium text-fg">
            {s.label}
            {edit}
          </span>
          {s.where && (
            <span title={s.where} className="truncate font-mono text-[11.5px] text-muted">
              {s.where}
            </span>
          )}
        </p>
        <Steps steps={s.before} />
        {s.facts.map((f) => (
          <p key={f} title={f} className="truncate text-xs text-muted">
            {f}
          </p>
        ))}
        {s.hosts.map((h) => (
          <a key={h} href={`https://${h}`} target="_blank" rel="noreferrer" className="block truncate text-xs text-accent-text hover:underline">
            {h}
          </a>
        ))}
        <Steps steps={s.after} />
      </div>
      <LastRun stage={s} />
    </div>
  );
}

/** Steps of the file, in order: their name, with what they do on hover. */
function Steps({ steps }: { steps: readonly StepPlan[] }) {
  if (steps.length === 0) return null;
  return (
    <ul className="space-y-0.5">
      {steps.map((st, i) => (
        <li key={`${st.name}-${i}`} title={st.detail} className="flex min-w-0 items-center gap-1.5 text-xs">
          <span aria-hidden className="size-1 shrink-0 rounded-full bg-line-strong" />
          <span className="shrink-0 font-medium text-fg">{st.name || st.action}</span>
          <span className="truncate font-mono text-[11px] text-faint">{st.detail}</span>
        </li>
      ))}
    </ul>
  );
}

function LastRun({ stage: s }: { stage: Stage }) {
  const last = s.last;
  const body = last ? (
    <>
      {last.view && <StatusDot tone={last.view.tone} live={last.view.live} label={last.view.label} />}
      <span className="truncate">{last.text ?? last.view?.label}</span>
      {last.took && <span className="ml-auto shrink-0 tabular">{last.took}</span>}
      {!last.took && last.at && <RelativeTime at={last.at} className="ml-auto shrink-0" />}
    </>
  ) : (
    <span className="text-faint">{s.key === "build" || s.key === "transfer" ? "Not in the last run" : "Not run yet"}</span>
  );
  const cls = "mt-auto flex min-w-0 items-center gap-1.5 border-t border-line px-3 py-2 text-xs text-muted";
  return last?.href ? (
    <Link href={last.href} className={cn(cls, "rounded-b-lg transition-colors hover:bg-raised hover:text-fg")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
