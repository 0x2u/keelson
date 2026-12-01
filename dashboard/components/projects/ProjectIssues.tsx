import type { Issue } from "@/contract/types";
import { orderedIssues } from "@/lib/project-config-core";

/** What is wrong with the file, one line each: severity in words (colour only on the word), where, why, and a jump to the line when it has one. */
export function ProjectIssues({ issues, onSelectLine }: { issues: Issue[]; onSelectLine?: (line: number) => void }) {
  return (
    <ul className="divide-y border-y text-sm">
      {orderedIssues(issues).map((issue, i) => {
        const line = issue.line ?? 0;
        return (
          <li key={`${i}-${issue.path}-${issue.message}`} className="flex items-start gap-3 py-2">
            <span className={issue.severity === "error" ? "w-16 shrink-0 text-destructive-text" : "w-16 shrink-0 text-warning-text"}>
              {issue.severity === "error" ? "Error" : "Warning"}
              <span className="sr-only">:</span>
            </span>
            <div className="min-w-0 flex-1">
              <span className="mr-2 break-all font-mono text-xs text-muted-foreground">{issue.path}</span>
              <span className="break-words">{issue.message}</span>
            </div>
            {line >= 1 &&
              (onSelectLine ? (
                <button type="button" onClick={() => onSelectLine(line)} className="shrink-0 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Go to line ${line}`}>
                  line {line}
                </button>
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground">line {line}</span>
              ))}
          </li>
        );
      })}
    </ul>
  );
}
