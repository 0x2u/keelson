import type { LogLine } from "@/contract/types";

/** A line of a log, with the service that wrote it where several are followed as one. */
export type SourcedLine = LogLine & { source?: string };

/** More than any stream sends again when it opens. */
const REMEMBERED = 1000;

/**
 * The latest lines of a log, to tell a new one from one that is sent again: a stream that opens starts with its last lines.
 * By the line itself and not by its time: a container that takes over began to write before the one it replaces stopped.
 */
export class SeenLines {
  private readonly keys = new Set<string>();

  /** Whether the line is new; from now on it is not. */
  add(line: LogLine): boolean {
    const key = `${line.time}|${line.replica ?? ""}|${line.stream}|${line.line}`;
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    if (this.keys.size > REMEMBERED) this.keys.delete(this.keys.values().next().value as string);
    return true;
  }
}
