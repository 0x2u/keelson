// The mark of a step in a list of steps: filled for the current one, quiet for the ones done, an outline for the ones to come.

export type StepState = "done" | "current" | "todo";

export const STEP = "flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular transition-colors";

export const STEP_TONE: Record<StepState, string> = {
  done: "bg-raised-strong text-fg",
  current: "bg-fg text-canvas",
  todo: "text-faint shadow-[inset_0_0_0_1px_var(--line-strong)]",
};
