import { CheckIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** Where the operator is: the steps in order; the ones already reached can be gone back to. */
export function Stepper<T extends string>({ steps, step, furthest, onGo }: { steps: readonly { id: T; label: string }[]; step: T; furthest: number; onGo: (id: T) => void }) {
  const at = steps.findIndex((s) => s.id === step);
  return (
    <nav aria-label="Progress" className="">
      <ol className="flex items-center gap-2">
        {steps.map((s, i) => {
          const reachable = i <= furthest;
          const state = i < at ? "done" : i === at ? "current" : "todo";
          return (
            <li key={s.id} className={cn("flex min-w-0 items-center gap-2", i < steps.length - 1 && "flex-1")}>
              <button
                type="button"
                disabled={!reachable || state === "current"}
                aria-current={state === "current" ? "step" : undefined}
                onClick={() => onGo(s.id)}
                className={cn(
                  "group flex min-w-0 items-center gap-2.5 rounded-lg py-1 pr-2 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default",
                  state === "current" ? "text-fg" : state === "done" ? "text-muted hover:text-fg" : "text-faint",
                )}
              >
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs tabular transition-colors",
                    state === "done" && "bg-accent text-on-accent",
                    state === "current" && "bg-accent-soft text-accent-text shadow-[inset_0_0_0_1.5px_var(--accent)]",
                    state === "todo" && "bg-raised text-faint shadow-[inset_0_0_0_1px_var(--line-strong)]",
                  )}
                >
                  {state === "done" ? <CheckIcon aria-hidden className="size-3.5" strokeWidth={3} /> : i + 1}
                </span>
                <span className={cn("truncate", state !== "current" && "max-sm:sr-only")}>{s.label}</span>
              </button>
              {i < steps.length - 1 && <span aria-hidden className={cn("h-px min-w-3 flex-1 rounded-full", i < at ? "bg-accent" : "bg-line-strong")} />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
