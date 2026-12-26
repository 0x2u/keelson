import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Meter } from "@/components/ui/data";
import { STEP, STEP_TONE } from "@/components/ui/steps";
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
      <div className="px-4 pb-4">
        <Meter value={done} max={steps.length} tone="success" size="sm" label={`${done} of ${steps.length} steps done`} />
      </div>
      <ol className="divide-y border-t">
        {steps.map((step, i) => (
          <li key={step.id} data-step={step.id} className={cn("flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4", step.current && "bg-sunken")}>
            <span
              aria-hidden
              className={cn(STEP, STEP_TONE[step.done ? "done" : step.current ? "current" : "todo"])}
            >
              {step.done ? <CheckIcon className="size-3.5" /> : i + 1}
            </span>
            <div className="min-w-0 flex-1 basis-56">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                <span className={cn(step.done && "text-muted")}>{step.title}</span>
                {step.optional && !step.done && <Badge tone="outline">Optional</Badge>}
              </p>
              {!step.done && <p className="mt-0.5 text-[13px] text-muted">{step.detail}</p>}
            </div>
            {step.done ? (
              <span className="text-[13px] text-faint">Done</span>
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
