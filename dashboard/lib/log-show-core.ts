import type { LogLine, LogShow } from "@/contract/types";

// What a live log is made of: what the service writes, the requests the proxy sent it, or both.

export const LOG_SHOWS: readonly { value: LogShow; label: string }[] = [
  { value: "output", label: "Output" },
  { value: "visits", label: "Visits" },
  { value: "all", label: "Both" },
];

/** The choice a text names; the output for anything else. */
export const parseLogShow = (text: string | null | undefined): LogShow => LOG_SHOWS.find((s) => s.value === text)?.value ?? "output";

/** The address of a log with the choice in it. */
export const withShow = (url: string, show: LogShow): string => (show === "output" ? url : `${url}${url.includes("?") ? "&" : "?"}show=${show}`);

/** Whether a line belongs to the choice: an agent older than the visits sends the output whatever it is asked. */
export const shownIn = (show: LogShow, line: Pick<LogLine, "stream">): boolean => show !== "visits" || line.stream === "visit";

/** Whether a line is a visit the service failed to answer: it starts with its status. */
export const failedVisit = (line: Pick<LogLine, "stream" | "line">): boolean => line.stream === "visit" && /^5\d\d /.test(line.line);
