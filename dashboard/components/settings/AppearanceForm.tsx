"use client";

import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const THEMES = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
] as const;

/** The theme of this browser. A choice shows at once: there is nothing to save. */
export function AppearanceForm() {
  const { theme, setTheme } = useTheme();
  // The theme is in the browser's storage, which the server cannot read: nothing is marked until the page runs.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  return (
    <Card className="flex max-w-2xl flex-wrap items-start justify-between gap-x-8 gap-y-4 p-4">
      <p id="theme-label" className="text-[13px] font-medium">
        Theme
      </p>
      <div role="radiogroup" aria-labelledby="theme-label" className="flex flex-wrap gap-4">
        {THEMES.map((t) => {
          const on = mounted && (theme ?? "system") === t.id;
          return (
            <button key={t.id} type="button" role="radio" aria-checked={on} onClick={() => setTheme(t.id)} className="group grid justify-items-start gap-2 outline-none">
              <span className={cn("block overflow-hidden rounded-lg group-focus-visible:ring-2 group-focus-visible:ring-accent group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-surface", on ? "shadow-[0_0_0_2px_var(--accent)]" : "shadow-[0_0_0_1px_var(--line-strong)]")}>
                <Preview theme={t.id} />
              </span>
              <span className={cn("text-xs", on ? "font-medium text-fg" : "text-muted")}>{t.label}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

/** A window of the dashboard in a theme, small. System is one half of each. */
function Preview({ theme }: { theme: (typeof THEMES)[number]["id"] }) {
  if (theme !== "system") return <MiniWindow dark={theme === "dark"} />;
  return (
    <span className="relative block">
      <MiniWindow dark={false} />
      <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
        <MiniWindow dark />
      </span>
    </span>
  );
}

function MiniWindow({ dark }: { dark: boolean }) {
  const c = dark ? { page: "#0a0a0a", card: "#111111", line: "#2a2a2a", text: "#ededed", quiet: "#5c5c5c" } : { page: "#fafafa", card: "#ffffff", line: "#e2e2e2", text: "#171717", quiet: "#c4c4c4" };
  return (
    <svg viewBox="0 0 112 70" aria-hidden className="block h-[70px] w-28">
      <rect width="112" height="70" fill={c.page} />
      <path d="M30.5 0V70" stroke={c.line} />
      <rect x="6" y="8" width="16" height="3" rx="1" fill={c.text} />
      <rect x="6" y="17" width="19" height="3" rx="1" fill={c.quiet} />
      <rect x="6" y="24" width="14" height="3" rx="1" fill={c.quiet} />
      <rect x="6" y="31" width="17" height="3" rx="1" fill={c.quiet} />
      <rect x="38" y="8" width="24" height="4" rx="1" fill={c.text} />
      <rect x="38.5" y="19.5" width="66" height="42" rx="3" fill={c.card} stroke={c.line} />
      <path d="M38.5 30H104.5M38.5 40.5H104.5M38.5 51H104.5" stroke={c.line} />
      <path d="M44 25H64M44 35.5H58M44 46H62M44 56.500H56" stroke={c.quiet} strokeWidth="2.5" />
    </svg>
  );
}
