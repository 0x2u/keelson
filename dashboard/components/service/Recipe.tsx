import { ArrowDownIcon, ArrowRightIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, StatusDot } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ICONS } from "@/components/ui/icons";
import type { RecipeEntry } from "@/lib/service-view-core";
import { cn } from "@/lib/utils";

/** One stage of the pipeline: its name over its content. */
function Stage({ title, icon, children, className }: { title: string; icon: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0", className)}>
      <h3 className="mb-3 flex items-center gap-2 text-xs font-medium text-faint [&_svg]:size-3.5">
        {icon}
        {title}
      </h3>
      {children}
    </div>
  );
}

/** The arrow between two stages: across on wide screens, down on narrow ones. */
function Flow() {
  return (
    <div aria-hidden className="flex items-center justify-center text-faint lg:pt-8">
      <ArrowDownIcon className="size-4 lg:hidden" />
      <ArrowRightIcon className="hidden size-4 lg:block" />
    </div>
  );
}

/** A trigger or a publish target: on (dot), off (it could be) or planned (reserved by the platform, never offered). */
function Entry({ entry }: { entry: RecipeEntry }) {
  const on = entry.state === "active";
  return (
    <li data-state={entry.state} className={cn("rounded-lg px-3 py-2", on ? "bg-success-soft/50 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--success)_30%,transparent)]" : "bg-sunken/60")}>
      <div className="flex items-center gap-2">
        {on ? <StatusDot tone="success" /> : <span aria-hidden className="size-2 shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--line-strong)]" />}
        <span className={cn("text-[13px]", on ? "font-medium text-fg" : "text-muted")}>{entry.label}</span>
        <span className="ml-auto shrink-0">{entry.state === "planned" ? <Badge tone="outline">Planned</Badge> : <span className="text-xs text-faint">{on ? "On" : "Off"}</span>}</span>
      </div>
      {entry.detail && <p className="mt-1 pl-4 font-mono text-[11.5px] break-words text-muted">{entry.detail}</p>}
      {entry.summary && !on && <p className="mt-0.5 pl-4 text-xs text-faint">{entry.summary}</p>}
    </li>
  );
}

/**
 * What the service does and when, as a pipeline: what starts a deployment, the phases one goes through (those of its latest),
 * and where a build publishes for a service that publishes. The project's file is the source of all of it.
 */
export function Recipe({ manual, triggers, phases, steps, publish, env, editHref }: { manual: boolean; triggers: RecipeEntry[]; phases: { name: string; label: string }[]; steps: RecipeEntry[]; publish: RecipeEntry[]; env: string; editHref: string }) {
  return (
    <div className="grid gap-4">
      <Card className="p-5">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.2fr)_auto_minmax(0,0.9fr)]">
          <Stage title="Deployed when" icon={<ICONS.branch />}>
            <ul className="grid gap-1.5">
              {triggers.map((t) => (
                <Entry key={t.name} entry={t} />
              ))}
            </ul>
            {manual && <p className="mt-2 text-xs text-muted">No trigger is set: this service is deployed on demand only.</p>}
          </Stage>
          <Flow />
          <Stage title="A deployment goes through" icon={<ICONS.deployment />}>
            {phases.length === 0 ? (
              <p className="rounded-lg bg-sunken/60 px-3 py-3 text-[13px] text-muted">No deployment yet: its phases show after the first.</p>
            ) : (
              <ol className="relative grid gap-0">
                {phases.map((p, i) => (
                  <li key={`${p.name}-${i}`} className="relative flex items-center gap-3 py-1.5">
                    {i < phases.length - 1 && <span aria-hidden className="absolute top-1/2 left-[11px] h-full w-px bg-line-strong" />}
                    <span className="tabular relative flex size-6 shrink-0 items-center justify-center rounded-full bg-raised text-[11px] font-medium text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]">{i + 1}</span>
                    <span className="text-[13px] text-fg">{p.label}</span>
                  </li>
                ))}
              </ol>
            )}
          </Stage>
          <Flow />
          <Stage title={publish.length > 0 ? "A build can publish to" : "Ends"} icon={publish.length > 0 ? <ICONS.cloud /> : <ICONS.domain />}>
            {publish.length > 0 ? (
              <ul className="grid gap-1.5">
                {publish.map((t) => (
                  <Entry key={t.name} entry={t} />
                ))}
              </ul>
            ) : (
              <div className="rounded-lg bg-success-soft/50 px-3 py-2.5 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--success)_30%,transparent)]">
                <p className="flex items-center gap-2 text-[13px] font-medium text-fg">
                  <StatusDot tone="success" /> Serving in {env}
                </p>
                <p className="mt-1 text-xs text-muted">Traffic moves once it is healthy; if it is not, the previous version keeps serving.</p>
              </div>
            )}
          </Stage>
        </div>
        <p className="mt-5 border-t pt-4 text-xs text-muted">
          The project&apos;s file says all of this.{" "}
          <Link href={editHref} className="font-medium text-accent-text underline-offset-4 hover:underline">
            Change it in the project&apos;s configuration
          </Link>
        </p>
      </Card>
      {steps.length > 0 && (
        <Card className="p-5">
          <h3 className="text-[13px] font-medium text-fg">Kinds of step a pipeline can have</h3>
          <p className="mt-0.5 text-xs text-muted">Steps run before or after the build and the activation, as the file declares them.</p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {steps.map((s) => (
              <li key={s.name} data-state={s.state} title={s.summary} className={cn("inline-flex items-center gap-1.5 rounded-md bg-raised px-2 py-1 font-mono text-xs shadow-[inset_0_0_0_1px_var(--line)]", s.state === "planned" ? "text-faint" : "text-fg")}>
                {s.label}
                {s.state === "planned" && <span className="font-sans text-[11px] text-faint">planned</span>}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
