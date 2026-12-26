import { CircleAlertIcon, CornerDownRightIcon, TriangleAlertIcon } from "lucide-react";
import type { Issue } from "@/contract/types";
import { orderedIssues } from "@/lib/project-config-core";
import { cn } from "@/lib/utils";

/**
 * What is wrong with the file, one entry each: the severity in words (with an icon, never colour alone), where, why, and a jump
 * to the line when it has one.
 */
export function ProjectIssues({ issues, onSelectLine, className }: { issues: Issue[]; onSelectLine?: (line: number) => void; className?: string }) {
  return (
    <ul className={cn("grid gap-1.5", className)}>
      {orderedIssues(issues).map((issue, i) => {
        const line = issue.line ?? 0;
        const error = issue.severity === "error";
        const Icon = error ? CircleAlertIcon : TriangleAlertIcon;
        return (
          <li key={`${i}-${issue.path}-${issue.message}`} data-severity={error ? "error" : "warning"} className={cn("flex items-start gap-2.5 rounded-lg px-3 py-2 text-[13px] leading-5", error ? "bg-danger-soft" : "bg-warning-soft")}>
            <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", error ? "text-danger-text" : "text-warning-text")} />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className={cn("text-xs font-semibold", error ? "text-danger-text" : "text-warning-text")}>
                  {error ? "Error" : "Warning"}
                  <span className="sr-only">:</span>
                </span>
                {issue.path && <code className="font-mono text-xs break-all text-muted">{issue.path}</code>}
              </p>
              <p className="[overflow-wrap:anywhere] text-fg">{issue.message}</p>
            </div>
            {line >= 1 &&
              (onSelectLine ? (
                <button
                  type="button"
                  onClick={() => onSelectLine(line)}
                  aria-label={`Go to line ${line}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-xs text-muted transition-colors outline-none hover:bg-surface hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <CornerDownRightIcon aria-hidden className="size-3" />
                  line {line}
                </button>
              ) : (
                <span className="shrink-0 px-1.5 py-0.5 font-mono text-xs text-muted">line {line}</span>
              ))}
          </li>
        );
      })}
    </ul>
  );
}
