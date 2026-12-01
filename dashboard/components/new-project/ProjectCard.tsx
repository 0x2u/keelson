"use client";

import { SelectField, TextField } from "@/components/forms/fields";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { nameIssue, type WizardServer } from "@/lib/new-project-wizard-core";

/** The project's name and the server its file is written on: the two answers every door needs. `name` is absent for a file that carries its own. */
export function ProjectCard({ name, onName, server, onServer, servers }: { name?: string; onName?: (name: string) => void; server: string | null; onServer: (id: string) => void; servers: WizardServer[] }) {
  const chosen = servers.find((s) => s.id === server);
  const problem = name === undefined || name === "" ? undefined : (nameIssue(name, chosen?.projects ?? []) ?? undefined);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Project</CardTitle>
        <CardDescription>{name === undefined ? "The file is written on the server you choose." : "The name is the project's key in its file and in addresses. The file is written on the server you choose."}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        {name !== undefined && onName && <TextField id="project-name" label="Name" required value={name} onChange={onName} mono error={problem} />}
        <SelectField
          id="project-server"
          label="Server"
          required
          value={server ?? ""}
          onChange={onServer}
          placeholder="Choose a server"
          options={servers.map((s) => ({ value: s.id, label: s.unusable === undefined ? s.name : `${s.name} (unavailable: ${s.unusable})` }))}
        />
      </CardContent>
    </Card>
  );
}
