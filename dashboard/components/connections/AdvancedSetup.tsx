import type { ReactNode } from "react";
import { Disclosure } from "@/components/connections/parts";

/** The manual way in, closed by default: creating the App by hand, a read-only token and the webhook secret on their own. */
export function AdvancedSetup({ children, defaultOpen = false }: { children: ReactNode; defaultOpen?: boolean }) {
  return (
    <Disclosure
      summary="Advanced / manual setup"
      hint="Create the GitHub App yourself and paste its key, connect a read-only token, or manage the webhook secret on its own."
      defaultOpen={defaultOpen}
      className="bg-transparent shadow-[inset_0_0_0_1px_var(--line-strong)]"
      contentClassName="grid gap-4 bg-canvas/30 p-3 sm:p-4"
    >
      {children}
    </Disclosure>
  );
}
