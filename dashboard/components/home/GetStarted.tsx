import { CheckIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { StartedStep } from "@/lib/get-started-core";
import { cn } from "@/lib/utils";

function Marker({ step, index }: { step: StartedStep; index: number }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
        step.done && "border-transparent bg-brand text-background",
        step.current && "border-foreground bg-foreground text-background",
        !step.done && !step.current && "text-muted-foreground",
      )}
    >
      {step.done ? <CheckIcon className="size-4" /> : index + 1}
    </span>
  );
}

/**
 * What a new installation needs, one step at a time: the step to do now is the only filled button, what cannot be done yet
 * says why, and the optional ones are marked. Derived from what exists (lib/get-started-core.ts), so it cannot be out of date.
 */
export function GetStarted({ steps }: { steps: StartedStep[] }) {
  return (
    <section aria-labelledby="get-started" className="max-w-3xl space-y-4">
      <div className="space-y-1">
        <h2 id="get-started" className="text-lg font-semibold">
          Welcome to Keelson
        </h2>
        <p className="text-sm text-muted-foreground">Two steps to your first deployment. The rest is optional and can wait.</p>
      </div>
      <ol className="divide-y rounded-xl border">
        {steps.map((step, i) => (
          <li key={step.id} className={cn("flex items-center gap-4 px-4 py-4 sm:px-5", step.done && "text-muted-foreground")}>
            <Marker step={step} index={i} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
                <span className={cn(step.done && "line-through decoration-muted-foreground/50")}>{step.title}</span>
                {step.optional && !step.done && <span className="text-xs font-normal text-muted-foreground">Optional</span>}
              </p>
              {!step.done && <p className="text-sm text-muted-foreground">{step.detail}</p>}
            </div>
            {step.done ? (
              <span className="text-sm text-muted-foreground">Done</span>
            ) : step.waiting ? (
              <span className="text-sm text-muted-foreground">{step.waiting}</span>
            ) : (
              <Button asChild variant={step.current ? "default" : "outline"} size="sm">
                <Link href={step.href}>{step.action}</Link>
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
