"use client";

import { useEffect, useRef } from "react";
import { DisabledWithReason } from "@/components/kit/actions";
import type { Control } from "@/components/service/ServiceActions";
import { Kbd } from "@/components/ui/code";
import { CHORD_TIMEOUT_MS, isTypingTarget } from "@/lib/shortcuts-core";
import { cn } from "@/lib/utils";

/** The letter that presses each control. */
export const LETTER: Record<Control["id"], string> = { deploy: "d", latest: "l", rollback: "b", promote: "p", restart: "r", start: "s", stop: "s" };

/** Start and Stop share a place: a service has one of the two to offer. */
export function placed(controls: readonly Control[]): Control[] {
  const stopped = controls.some((c) => c.id === "start" && c.enabled);
  return controls.filter((c) => c.id !== (stopped ? "stop" : "start"));
}

/** Whether something is open over the page, that takes the keys. */
export const covered = (): boolean => document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;

/**
 * Calls `press` with a letter typed on the page: not in a field, not under a dialog, not with a modifier, and not the second
 * letter of a "g then a letter" (that one goes to a page).
 */
export function useLetters(press: (key: string, e: KeyboardEvent) => void): void {
  const latest = useRef(press);
  useEffect(() => {
    latest.current = press;
  });
  useEffect(() => {
    let chordAt = 0;
    const onKey = (e: KeyboardEvent) => {
      // A menu or a dialog that Escape has just closed took the key.
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || covered() || isTypingTarget(e.target instanceof HTMLElement ? e.target : null)) return;
      const chord = Date.now() - chordAt <= CHORD_TIMEOUT_MS;
      chordAt = e.key === "g" && !chord ? Date.now() : 0;
      if (!chord && e.key !== "g") latest.current(e.key, e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * The controls of what is picked, as keys: each says what it does, on what, and the letter that presses it; one that cannot be
 * used stays in its place and says why, so that the hand finds the others where they were. `lead` is the one to press first.
 */
export function Keys({ controls, label, lead = "deploy" }: { controls: readonly Control[]; label: string; lead?: Control["id"] }) {
  const shown = placed(controls);
  useLetters((key, e) => {
    if (e.repeat) return;
    const control = shown.find((c) => LETTER[c.id] === key && c.enabled);
    if (!control) return;
    e.preventDefault();
    control.press();
  });
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2">
      {shown.map((c) => (
        <Key key={c.id} control={c} primary={c.id === lead} />
      ))}
    </div>
  );
}

function Key({ control: c, primary }: { control: Control; primary: boolean }) {
  const key = (
    <button
      type="button"
      disabled={!c.enabled}
      onClick={c.press}
      data-action={c.id}
      aria-keyshortcuts={LETTER[c.id]}
      className={cn(
        "flex h-full w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left transition-[background-color,transform] duration-75 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
        c.enabled ? "active:translate-y-px" : "cursor-not-allowed",
        primary && c.enabled ? "bg-fg text-canvas hover:bg-fg/88" : c.enabled ? "bg-overlay/60 text-fg shadow-key hover:bg-overlay active:bg-raised" : "text-faint shadow-[inset_0_0_0_1px_var(--line)]",
      )}
    >
      <span className="flex w-full items-center gap-2 text-[13px] leading-5 font-medium">
        <c.icon className={cn("size-3.5 shrink-0", c.enabled && c.tone === "danger" && "text-danger-text")} aria-hidden />
        <span className={cn("min-w-0 flex-1 truncate", c.enabled && c.tone === "danger" && "text-danger-text")}>{c.label}</span>
        {c.enabled && <Kbd className={cn("h-4 min-w-4 text-[10px] uppercase max-lg:hidden", primary && "text-canvas/80 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--canvas)_35%,transparent)]")}>{LETTER[c.id]}</Kbd>}
      </span>
      <span className={cn("narrow line-clamp-2 text-xs leading-4", primary && c.enabled ? "text-canvas/75" : c.enabled ? "text-muted" : "text-faint")}>{c.enabled ? c.effect : (c.note ?? "Not available")}</span>
    </button>
  );
  return c.enabled ? (
    key
  ) : (
    <DisabledWithReason reason={c.note ?? "Not available"} className="flex rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {key}
    </DisabledWithReason>
  );
}
