"use client";

import { BellOffIcon } from "lucide-react";
import { putAsideAction, putBackAction } from "@/app/attention-actions";
import { toastActionError, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/overlay";
import type { ActionOutcome } from "@/lib/ops/outcome";
import { ASIDE_FOR, ASIDE_LABELS, type AsideFor } from "@/lib/attention-aside-core";

/** The call, with its failure said in a toast: these controls sit in a line that has no room for it. */
function saying(title: string, call: () => Promise<ActionOutcome<null>>) {
  return async () => {
    const result = await call();
    if (!result.ok) toastActionError(title, result.error);
    return result;
  };
}

/** Puts items aside one after the other, and stops at the first that is refused. */
export const putAside = (ids: readonly string[], how: AsideFor) =>
  saying("Could not put it aside", async () => {
    for (const id of ids) {
      const result = await putAsideAction(id, how);
      if (!result.ok) return result;
    }
    return { ok: true, value: null };
  });

/** Puts an item aside, for as long as chosen. */
export function PutAside({ id, name }: { id: string; name: string }) {
  const op = useOpAction();
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`Put aside: ${name}`} disabled={op.pending}>
          <BellOffIcon />
        </Button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel>Put aside</MenuLabel>
        {ASIDE_FOR.map((how) => (
          <MenuItem key={how} onSelect={() => op.run(putAside([id], how))}>
            {ASIDE_LABELS[how]}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

export function PutBack({ id, name }: { id: string; name: string }) {
  const op = useOpAction();
  return (
    <Button variant="ghost" size="xs" aria-label={`Show again: ${name}`} loading={op.pending} onClick={() => op.run(saying("Could not show it again", () => putBackAction(id)))}>
      Show again
    </Button>
  );
}
