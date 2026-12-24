import { useCallback, useLayoutEffect, useRef, useState } from "react";

/** How far from the bottom (px) still counts as "at the bottom". */
const BOTTOM_SLACK = 24;

/**
 * Keeps a scrolling panel on its newest line while content is added, until the reader scrolls away from the bottom; going
 * back down, or `setFollow(true)`, follows again. Give `panel` to the scrolling element and `measure` to its `onScroll` (and
 * to whatever else changes its height without a render). Nothing moves while `enabled` is false.
 */
export function useFollow<T extends HTMLElement>(enabled = true) {
  const panel = useRef<T>(null);
  const [follow, setFollow] = useState(true);

  // On every render, not on a count of lines: a log that drops its oldest lines changes without growing. Before the paint, not
  // after: a scroll event read between the new lines and the scroll would take them for a reader who went up.
  useLayoutEffect(() => {
    const el = panel.current;
    if (enabled && follow && el) el.scrollTop = el.scrollHeight;
  });

  const measure = useCallback(() => {
    const el = panel.current;
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_SLACK);
  }, []);

  return { panel, follow, setFollow, measure };
}
