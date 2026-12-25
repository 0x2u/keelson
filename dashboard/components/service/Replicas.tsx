import { StatusDot, StatusText } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { Table, TBody, TD, TR, RowLink } from "@/components/ui/table";
import { PillLinks } from "@/components/ui/tabs";
import type { ReplicasView } from "@/contract/types";
import { replicaLabel, replicasSummary, REPLICA_STATES } from "@/lib/replicas-core";

/** The address of a tab of the service for one replica (`base` already has a query). */
const replicaHref = (base: string, container: string) => `${base}&replica=${encodeURIComponent(replicaLabel(container))}`;

/** The containers of a service that runs several, each with its state; a row opens its log (`logs`: the address of the logs tab). */
export function ReplicasCard({ replicas, logs }: { replicas: ReplicasView; logs: string }) {
  return (
    <Card className="mt-4 overflow-hidden">
      <CardHeader title="Replicas" description={replicasSummary(replicas)} />
      {replicas.items.length > 0 && (
        <Table className="border-t">
          <TBody>
            {replicas.items.map((r) => (
              <TR key={r.container}>
                <TD className="w-0 tabular text-faint">{replicaLabel(r.container)}</TD>
                <TD>
                  <RowLink href={replicaHref(logs, r.container)} className="font-mono text-xs font-normal break-all" title="Open its log">
                    {r.container}
                  </RowLink>
                </TD>
                <TD className="text-right">
                  {r.exit_code !== undefined && r.exit_code !== 0 && <span className="mr-3 text-xs text-muted">exit code {r.exit_code}</span>}
                  <StatusText view={REPLICA_STATES[r.state]} />
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Card>
  );
}

/** Which replica a tab reads: all of them, or one. Nothing for a service that has one container. */
export function ReplicaPills({ replicas, selected, base }: { replicas: ReplicasView | undefined; selected: string | undefined; base: string }) {
  if (!replicas || replicas.items.length < 2) return null;
  return (
    <PillLinks
      label="Replica"
      items={[
        { href: base, label: "All replicas", active: selected === undefined },
        ...replicas.items.map((r) => ({
          href: replicaHref(base, r.container),
          label: replicaLabel(r.container),
          active: selected === r.container,
          dot: r.state === "serving" ? undefined : <StatusDot tone={REPLICA_STATES[r.state].tone} label={REPLICA_STATES[r.state].label} />,
        })),
      ]}
    />
  );
}
