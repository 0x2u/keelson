import Link from "next/link";
import { DefinitionItem, DefinitionList, InlineLink, PageSection } from "@/components/layout";
import { RetentionForm } from "@/components/settings/RetentionForm";
import { EmptyState, Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { serverHref } from "@/lib/nav-core";
import { ICONS } from "@/lib/icons";
import type { ServerRetentionView } from "@/lib/retention-core";

function ServerRetention({ view }: { view: ServerRetentionView }) {
  const { state } = view;
  return (
    <Card data-server={view.id}>
      <CardHeader>
        <CardTitle>
          <InlineLink href={serverHref(view.id)}>{view.name}</InlineLink>
        </CardTitle>
        <CardDescription>What this server keeps, and the room its history takes.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {state.kind === "unavailable" ? (
          <Notice tone="warning" title="Can't tell">
            {state.reason}
          </Notice>
        ) : (
          <>
            <DefinitionList data-testid="in-force">
              {state.rows.map((row) => (
                <DefinitionItem key={row.key} label={row.label}>
                  {row.value}
                </DefinitionItem>
              ))}
            </DefinitionList>
            <div className="space-y-2" data-testid="room">
              <p className="text-sm">
                History takes <span className="font-medium">{state.room.total}</span>: {state.room.database} in the {"agent's"} database and {state.room.artifacts} of artifacts.
              </p>
              {state.room.tables.length > 0 && (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Largest tables</TableHead>
                      <TableHead className="text-right">Rows</TableHead>
                      <TableHead className="text-right">Size</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {state.room.tables.map((t) => (
                      <TableRow key={t.name}>
                        <TableCell className="font-mono">{t.name}</TableCell>
                        <TableCell className="text-right tabular-nums">{t.rows}</TableCell>
                        <TableCell className="text-right tabular-nums">{t.size}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
            <RetentionForm serverId={view.id} baseHash={state.baseHash} initial={state.draft} readOnly={state.readOnly} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** The retention of every server that runs services: in force, the room it takes, and the form that changes it. */
export function RetentionList({ views }: { views: ServerRetentionView[] }) {
  if (views.length === 0) {
    return (
      <div data-testid="retention-empty">
        <EmptyState
          bordered
          icon={ICONS.server}
          title="No servers yet"
          action={
            <Button asChild size="sm">
              <Link href="/servers/new">Add a server</Link>
            </Button>
          }
        >
          Each server keeps its own history: add one to see what it keeps.
        </EmptyState>
      </div>
    );
  }
  return (
    <PageSection id="retention-servers" title="Servers" className="max-w-4xl">
      <div className="grid gap-6">
        {views.map((view) => (
          <ServerRetention key={view.id} view={view} />
        ))}
      </div>
    </PageSection>
  );
}
