import { CloudOffIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { RetentionForm } from "@/components/settings/RetentionForm";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Callout, EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { TextLink } from "@/components/ui/page";
import { TBody, TD, TH, THead, TR, Table } from "@/components/ui/table";
import { serverHref } from "@/lib/nav-core";
import type { ServerRetentionView } from "@/lib/retention-core";

function ServerRetention({ view }: { view: ServerRetentionView }) {
  const { state } = view;
  return (
    <Card data-server={view.id}>
      <CardHeader
        title={
          <TextLink href={serverHref(view.id)} className="font-mono text-fg">
            {view.name}
          </TextLink>
        }
        description="What this server keeps, and the room its history takes."
        actions={state.kind === "ready" ? <span className="tabular text-[13px] text-muted">{state.room.total}</span> : undefined}
      />
      {state.kind === "unavailable" ? (
        <CardBody>
          <Callout tone="warning" icon={<CloudOffIcon />} title="Can't tell">
            {state.reason}
          </Callout>
        </CardBody>
      ) : (
        <>
          <dl data-testid="in-force" className="grid grid-cols-2 border-y sm:grid-cols-4">
            {state.rows.map((row, i) => (
              <div key={row.key} className={`min-w-0 px-5 py-3.5 ${i > 0 ? "sm:border-l" : ""} ${i % 2 === 1 ? "border-l" : ""} ${i >= 2 ? "border-t sm:border-t-0" : ""}`}>
                <dt className="text-xs font-medium text-faint">{row.label}</dt>
                <dd className="mt-1 text-[13px] text-fg">{row.value}</dd>
              </div>
            ))}
          </dl>
          <CardBody className="grid gap-6 pt-5">
            <div className="grid gap-3" data-testid="room">
              <p className="text-[13px] text-muted">
                History takes <span className="tabular font-medium text-fg">{state.room.total}</span>: {state.room.database} in the agent&apos;s database and {state.room.artifacts} of artifacts.
              </p>
              {state.room.tables.length > 0 && (
                <div className="overflow-hidden rounded-lg shadow-[inset_0_0_0_1px_var(--line)]">
                  <Table>
                    <THead>
                      <TR>
                        <TH>Largest tables</TH>
                        <TH className="text-right">Rows</TH>
                        <TH className="text-right">Size</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {state.room.tables.map((t) => (
                        <TR key={t.name}>
                          <TD className="py-2 font-mono text-xs">{t.name}</TD>
                          <TD className="tabular py-2 text-right text-muted">{t.rows.toLocaleString("en")}</TD>
                          <TD className="tabular py-2 text-right">{t.size}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              )}
            </div>
            <RetentionForm serverId={view.id} baseHash={state.baseHash} initial={state.draft} readOnly={state.readOnly} />
          </CardBody>
        </>
      )}
    </Card>
  );
}

/** The retention of every server that runs services: in force, the room it takes, and the form that changes it. */
export function RetentionList({ views }: { views: ServerRetentionView[] }) {
  if (views.length === 0) {
    return (
      <Card data-testid="retention-empty">
        <EmptyState
          icon={<ICONS.server />}
          title="No servers yet"
          description="Each server keeps its own history: add one to see what it keeps."
          actions={
            <Button asChild variant="primary" size="sm">
              <Link href="/servers/new">
                <PlusIcon /> Add a server
              </Link>
            </Button>
          }
        />
      </Card>
    );
  }
  return (
    <div className="grid gap-4">
      {views.map((view) => (
        <ServerRetention key={view.id} view={view} />
      ))}
    </div>
  );
}
