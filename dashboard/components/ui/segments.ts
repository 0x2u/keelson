// A segmented control: a well with the options side by side, the chosen one on a knob. For the choices of a form and the ranges
// of a chart. Pages are tabs with a line under the current one (TabLinks).

export const SEGMENTS = "no-scrollbar relative inline-flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-md bg-raised p-0.5";
export const SEGMENT = "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-45";
export const segmentTone = (on: boolean) => (on ? "bg-knob text-fg shadow-knob" : "text-muted hover:text-fg");
