"use client";

import { CheckIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useState, useSyncExternalStore } from "react";
import { Card } from "@/components/ui/card";
import { SwitchField } from "@/components/ui/form";
import { ACCENTS, ACCENT_COOKIE, BACKDROP_COOKIE, type Accent, type Appearance } from "@/lib/appearance-core";
import { cn } from "@/lib/utils";

const YEAR = 31_536_000;
const THEMES = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "system", label: "Auto" },
] as const;

/** Puts a choice on the page, as the root layout will on the next load, and in the cookie that tells it so. */
function apply(attribute: "accent" | "backdrop", cookie: string, value: string) {
  document.documentElement.dataset[attribute] = value;
  document.cookie = `${cookie}=${value}; path=/; max-age=${YEAR}; samesite=lax`;
}

/** The theme, the accent and the backdrop of this browser. Each choice shows at once: there is nothing to save. */
export function AppearanceForm({ initial }: { initial: Appearance }) {
  const { theme, setTheme } = useTheme();
  // The theme is in the browser's storage, which the server cannot read: nothing is marked until the page runs.
  const mounted = useSyncExternalStore(() => () => {}, () => true, () => false);
  const [accent, setAccent] = useState(initial.accent);
  const [backdrop, setBackdrop] = useState(initial.backdrop);

  function chooseAccent(next: Accent) {
    setAccent(next);
    apply("accent", ACCENT_COOKIE, next);
  }

  function chooseBackdrop(on: boolean) {
    setBackdrop(on);
    apply("backdrop", BACKDROP_COOKIE, on ? "on" : "off");
  }

  return (
    <Card className="max-w-2xl divide-y">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4 p-5">
        <p id="theme-label" className="text-[13px] font-medium">
          Theme
        </p>
        <div role="radiogroup" aria-labelledby="theme-label" className="flex flex-wrap gap-4">
          {THEMES.map((t) => {
            const on = mounted && (theme ?? "system") === t.id;
            return (
              <button key={t.id} type="button" role="radio" aria-checked={on} onClick={() => setTheme(t.id)} className="group grid justify-items-center gap-2 rounded-lg outline-none">
                <span className={cn("block rounded-lg p-[3px] group-focus-visible:ring-2 group-focus-visible:ring-accent", on ? "shadow-[inset_0_0_0_2px_var(--accent)]" : "shadow-[inset_0_0_0_1px_var(--line)]")}>
                  <Preview theme={t.id} />
                </span>
                <span className={cn("text-xs", on ? "font-semibold text-fg" : "text-muted")}>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 p-5">
        <p id="accent-label" className="text-[13px] font-medium">
          Accent
        </p>
        <div role="radiogroup" aria-labelledby="accent-label" className="flex gap-3">
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              role="radio"
              aria-checked={a.id === accent}
              aria-label={a.label}
              title={a.label}
              onClick={() => chooseAccent(a.id)}
              className={cn("flex size-7 items-center justify-center rounded-full bg-(--swatch) text-white outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface", SWATCH[a.id])}
            >
              {a.id === accent && <CheckIcon className="size-4" strokeWidth={3} aria-hidden />}
            </button>
          ))}
        </div>
      </div>
      <div className="p-5">
        <SwitchField id="backdrop" label="Backdrop" hint="The ribbons of light behind the pages. Without them the background is plain." checked={backdrop} onCheckedChange={chooseBackdrop} />
      </div>
    </Card>
  );
}

/** Each accent as it is picked, whatever the theme. */
const SWATCH: Record<Accent, string> = {
  blue: "[--swatch:#3f7fe8]",
  purple: "[--swatch:#9a5bd0]",
  pink: "[--swatch:#d1498f]",
  graphite: "[--swatch:#6b707c]",
};

/** A window of the dashboard in a theme, small. Auto is one half of each. */
function Preview({ theme }: { theme: (typeof THEMES)[number]["id"] }) {
  if (theme === "system") {
    return (
      <span className="relative block">
        <MiniWindow dark={false} />
        <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
          <MiniWindow dark />
        </span>
      </span>
    );
  }
  return <MiniWindow dark={theme === "dark"} />;
}

function MiniWindow({ dark }: { dark: boolean }) {
  return (
    <svg viewBox="0 0 96 60" aria-hidden className="block h-[60px] w-24 rounded-md">
      <rect width="96" height="60" fill={dark ? "#101114" : "#e2e4ea"} />
      <path d="M52 60C58 34 70 12 96 4V60Z" fill={dark ? "#2a2c33" : "#f6f7f9"} />
      <rect x="5" y="5" width="24" height="50" rx="5" fill={dark ? "#26282e" : "#ffffff"} />
      <rect x="9" y="11" width="13" height="3" rx="1.5" fill="var(--accent)" />
      <rect x="9" y="18" width="16" height="3" rx="1.5" fill={dark ? "#4a4d57" : "#cbced6"} />
      <rect x="9" y="25" width="11" height="3" rx="1.5" fill={dark ? "#4a4d57" : "#cbced6"} />
      <rect x="34" y="5" width="57" height="22" rx="5" fill={dark ? "#1f2025" : "#ffffff"} />
      <rect x="34" y="31" width="26" height="24" rx="5" fill={dark ? "#1f2025" : "#ffffff"} />
      <rect x="65" y="31" width="26" height="24" rx="5" fill={dark ? "#1f2025" : "#ffffff"} />
    </svg>
  );
}
