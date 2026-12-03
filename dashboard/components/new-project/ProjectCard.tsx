"use client";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { SelectField, TextField } from "@/components/ui/form";
import { nameIssue, type WizardServer } from "@/lib/new-project-wizard-core";
import { cn } from "@/lib/utils";

/**
 * The project's name and the server its file is written on: the two answers every door needs. `name` is absent for a file that
 * carries its own. `compact` stacks the fields (a side panel).
 */
export function ProjectCard({ name, onName, server, onServer, servers, compact = false }: { name?: string; onName?: (name: string) => void; server: string | null; onServer: (id: string) => void; servers: WizardServer[]; compact?: boolean }) {
  const chosen = servers.find((s) => s.id === server);
  const unusable = servers.filter((s) => s.unusable !== undefined);
  const problem = name === undefined || name === "" ? undefined : (nameIssue(name, chosen?.projects ?? []) ?? undefined);
  return (
    <Card>
      <CardHeader
        title="Project"
        titleAs="h3"
        description={name === undefined ? "The file names the project. It is written on the server you choose." : "Its name is its key in the file and in addresses. The file is written on the server you choose."}
      />
      <CardBody className={cn("grid gap-4", !compact && "sm:grid-cols-2")}>
        {name !== undefined && onName && (
          <TextField id="project-name" label="Name" value={name} onChange={(e) => onName(e.target.value)} placeholder="my-project" autoComplete="off" mono error={problem} />
        )}
        <SelectField
          id="project-server"
          label="Server"
          value={server ?? undefined}
          onValueChange={onServer}
          placeholder="Choose a server"
          hint={
            unusable.length === 0 ? (
              "An online server that is not read-only here."
            ) : (
              <>
                Not offered:{" "}
                {unusable.map((s, i) => (
                  <span key={s.id}>
                    {i > 0 && "; "}
                    <span className="font-medium text-fg">{s.name}</span> ({s.unusable})
                  </span>
                ))}
                .
              </>
            )
          }
          options={servers.map((s) => ({ value: s.id, label: s.name, disabled: s.unusable !== undefined, hint: s.unusable === undefined ? undefined : `unavailable: ${s.unusable}` }))}
        />
      </CardBody>
    </Card>
  );
}
