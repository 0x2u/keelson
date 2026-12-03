import type { Ref, RestoreTest } from "@/contract/types";
import { StatusText } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/feedback";
import { RelativeTime } from "@/components/ui/time";
import { testProgress } from "@/lib/readiness-run-core";
import { restoreTests } from "@/lib/service-data";
import type { StatusView } from "@/lib/status-core";

/** How a restore test ended, as a state: running, passed or failed. */
export function restoreTestView(test: RestoreTest): StatusView {
  const phase = testProgress(test).phase;
  if (phase === "running") return { tone: "info", label: "Running", live: true };
  return phase === "passed" ? { tone: "success", label: "Passed" } : { tone: "danger", label: "Failed" };
}

/** The latest restore test of a database in a list, read on its own so the list shows before it. */
export async function RestoreTestStatus({ serverId, service }: { serverId: string; service: Ref }) {
  const tests = await restoreTests(serverId, service);
  if (tests.error !== undefined) {
    return (
      <span className="text-xs text-faint" title={tests.error}>
        Could not be read
      </span>
    );
  }
  const latest = tests.data[0];
  if (!latest) return <span className="text-muted">Never tested</span>;
  return (
    <span className="grid justify-items-start gap-0.5">
      <StatusText view={restoreTestView(latest)} />
      <RelativeTime at={latest.started_at} className="text-xs text-faint" />
    </span>
  );
}

export function RestoreTestStatusSkeleton() {
  return <Skeleton className="h-4 w-24" />;
}
