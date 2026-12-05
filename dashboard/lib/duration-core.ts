// A duration as the agent's files write it (Go's syntax: 90s, 5m, 1h30m), checked as it is typed. Pure, so that the
// forms' models can use it on the server as well as in the browser.

const DURATION = /^(\d+(\.\d+)?(ns|us|µs|ms|s|m|h))+$/;

export const DURATION_HINT = "A number and a unit, for example 90s, 5m or 1h30m.";

/** Why a typed duration is not one; undefined when it is, or when nothing is typed. */
export function durationError(value: string): string | undefined {
  const text = value.trim();
  if (text === "" || DURATION.test(text)) return undefined;
  return `Not a duration. ${DURATION_HINT}`;
}
