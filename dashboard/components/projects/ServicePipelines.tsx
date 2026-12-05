import { ChevronRightIcon, PencilIcon } from "lucide-react";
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
 * The pipeline of each service, one card per service and environment: its stages side by side as the file sets them up
 * (what starts it, where and with what it builds, the steps around the roll out, the hosts it serves), each closed by how
 * it went the last time, which opens that job of that run. With `edit`, a pencil on a stage opens its form; the one of
 * Live opens the Routes tab on the routes of the service (on the form of a new one when it has none).
 */
export function ServicePipelines({ pipelines, hrefOf, editHref, edit }: { pipelines: readonly ServicePipeline[]; hrefOf: (p: ServicePipeline) => string; editHref: (line?: number) => string; edit?: PipelineEdit }) {
  return (
    <div className="space-y-4">
      {pipelines.map((p) => {
        const source = edit?.sourceOf(p);
        const pencil = (key: Stage["key"]): ReactNode => {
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
          <Card key={`${p.service}@${p.env}`} data-service={p.service} className="p-4">
            <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={hrefOf(p)} className="rounded-sm text-[15px] font-semibold text-fg hover:text-accent-text">
                {p.service}
              </Link>
              <Badge tone="outline">{KIND_LABEL[p.kind]}</Badge>
              <span className="text-[13px] text-muted">{p.env}</span>
              {p.version && <Version value={p.version} serving />}
              <Link href={editHref(p.line)} className="ml-auto inline-flex items-center gap-1.5 rounded-sm text-[13px] text-muted hover:text-fg">
                <PencilIcon className="size-3.5" aria-hidden />
                Edit in the file
              </Link>
            </div>
            <ol aria-label={`Pipeline of ${p.service} in ${p.env}`} className="flex flex-col items-stretch gap-2 lg:flex-row">
              {p.stages.map((s, i) => (
                <li key={s.key} className="flex min-w-0 flex-1 flex-col items-stretch gap-2 lg:flex-row">
                  {i > 0 && <ChevronRightIcon aria-hidden className="mx-auto size-4 shrink-0 rotate-90 self-center text-faint lg:rotate-0" />}
                  <StageBox stage={s} edit={pencil(s.key)} />
                </li>
              ))}
            </ol>
          </Card>
        );
      })}
    </div>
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
