"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";

/**
 * The open state of a dialog that a link can open (`?deploy=1`, the palette's links): it starts open when the page was reached
 * through such a link, and closing it takes `param` off the address, so a reload or the back button does not open it again. A
 * link only ever opens the dialog that asks: nothing is deployed, rolled back or promoted until the operator confirms in it.
 */
export function useIntentDialog(intent: boolean, param: string): [boolean, (open: boolean) => void] {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [open, setOpen] = useState(intent);
  return [
    open,
    (next) => {
      setOpen(next);
      if (!next && search.has(param)) {
        const rest = new URLSearchParams(search.toString());
        rest.delete(param);
        const text = rest.toString();
        router.replace(text === "" ? pathname : `${pathname}?${text}`, { scroll: false });
      }
    },
  ];
}
