/** An object with string keys (not an array, not null): its fields stay `unknown` until each one is checked. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
