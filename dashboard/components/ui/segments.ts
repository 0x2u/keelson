// A segmented control: a well with the options side by side, the chosen one on a knob. Shared by the tabs (links, panels) and
// the choice of a form.

export const SEGMENTS = "no-scrollbar relative inline-flex w-fit max-w-full items-center gap-0.5 overflow-x-auto rounded-lg bg-raised p-[3px] backdrop-blur-2xl";
export const SEGMENT = "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset disabled:opacity-45";
export const segmentTone = (on: boolean) => (on ? "bg-knob text-fg shadow-knob" : "text-muted hover:text-fg");
