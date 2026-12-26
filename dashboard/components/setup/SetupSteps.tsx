import { CheckIcon } from "lucide-react";
import { STEP, STEP_TONE } from "@/components/ui/steps";
import { cn } from "@/lib/utils";

const STEPS = ["Password", "Recovery file", "Second factor"] as const;

/** Where the operator is in the first-run setup: three steps, the finished ones checked, the current one marked for assistive technology. */
export function SetupSteps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol aria-label="Setup steps" className="mb-8 flex items-center gap-2">
      {STEPS.map((label, index) => {
        const step = index + 1;
        const done = step < current;
        const now = step === current;
        return (
          <li key={label} aria-current={now ? "step" : undefined} className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden
              className={cn(STEP, STEP_TONE[now ? "current" : done ? "done" : "todo"])}
            >
              {done ? <CheckIcon className="size-3.5" strokeWidth={3} /> : step}
            </span>
            <span className={cn("truncate text-xs", now ? "font-medium text-fg" : done ? "text-muted" : "text-faint")}>
              {label}
              {done && <span className="sr-only"> (done)</span>}
            </span>
            {step < STEPS.length && <span aria-hidden className="h-px min-w-3 flex-1 bg-line-strong" />}
          </li>
        );
      })}
    </ol>
  );
}
