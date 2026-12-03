import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/data";
import type { StartedStep } from "@/lib/get-started-core";
import { cn } from "@/lib/utils";

/**
 * What a new installation needs, one step at a time: the step to do now is the only primary button, what cannot be done yet
 * says why, and the optional ones are marked. Derived from what exists (lib/get-started-core.ts), so it cannot be out of date.
 */
export function GetStarted({ steps }: { steps: StartedStep[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <Card className="overflow-hidden" data-testid="get-started">
      <CardHeader
        title="Get started"
        description="Two steps to your first deployment. The rest is optional and can wait."
        actions={
          <span className="tabular text-xs text-muted">
            {done} of {steps.length} done
          </span>
        }
      />
      <div className="px-5 pb-4">
        <Meter value={done} max={steps.length} tone="success" size="sm" label={`${done} of ${steps.length} steps done`} />
      </div>
      <ol className="divide-y border-t">
        {steps.map((step, i) => (
          <li key={step.id} data-step={step.id} className={cn("flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4", step.current && "bg-accent-soft/40")}>
            <span
              aria-hidden
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                step.done && "bg-success-soft text-success-text",
                step.current && "bg-accent text-on-accent",
                !step.done && !step.current && "bg-raised text-muted shadow-[inset_0_0_0_1px_var(--line-strong)]",
              )}
            >
              {step.done ? <CheckIcon className="size-4" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1 basis-56">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                <span className={cn(step.done && "text-muted line-through decoration-faint")}>{step.title}</span>
                {step.optional && !step.done && <Badge tone="outline">Optional</Badge>}
              </p>
              {!step.done && <p className="mt-0.5 text-[13px] text-muted">{step.detail}</p>}
            </div>
            {step.done ? (
              <span className="text-[13px] text-success-text">Done</span>
            ) : step.waiting ? (
              <span className="text-[13px] text-faint">{step.waiting}</span>
            ) : (
              <Button asChild size="sm" variant={step.current ? "primary" : "secondary"}>
                <Link href={step.href}>{step.action}</Link>
              </Button>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
