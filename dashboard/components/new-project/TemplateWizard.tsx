"use client";

import { useMemo, useState } from "react";
import { GeneratedHost } from "@/components/new-project/GeneratedHost";
import { ProjectCard } from "@/components/new-project/ProjectCard";
import { ProposalFile } from "@/components/new-project/ProposalFile";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextField } from "@/components/ui/form";
import { hostIssue, initialServer, type WizardServer } from "@/lib/new-project-wizard-core";
import { renderTemplate, templateBlockers, templateWarnings } from "@/lib/templates-core";
import type { Template } from "@/lib/templates-data";
import type { VolumeBackupSupport } from "@/lib/volume-backup-core";

function backupNote(support: VolumeBackupSupport): string {
  if (!support.supported) return "Its data is not backed up: this server's agent is too old to back up a volume.";
  if (support.target) return "Its data is backed up every night at 03:00 UTC, with the key and destinations of this server's other backups.";
  return "The file has no backup: no backup key is in use on this server yet. Once deployed, open the service and choose Back it up.";
}

/**
 * The review step of a template: the project file it writes, with the project's name, the server and a domain as the only
 * answers. It ends in the same place as the image door, the file shown and checked by the agent, and nothing is written before
 * Create. Editing the text by hand ends the link with the form, until the proposal is taken back.
 */
export function TemplateWizard({ template, servers, initialServerId, publicUrl = null, backups = {} }: { template: Template; servers: WizardServer[]; initialServerId?: string; publicUrl?: string | null; backups?: Record<string, VolumeBackupSupport> }) {
  const [name, setName] = useState(template.id);
  const [host, setHost] = useState("");
  const [server, setServer] = useState<string | null>(initialServer(servers, initialServerId));
  const [text, setText] = useState<string | null>(null);

  const support = server === null ? undefined : backups[server];
  const privateNetwork = servers.find((s) => s.id === server)?.privateNetwork;
  const proposal = useMemo(() => renderTemplate(template, { name, host, backup: support?.target, privateNetwork }), [template, name, host, support, privateNetwork]);
  const content = text ?? proposal;
  const problems = templateBlockers({ template, name, server: servers.find((s) => s.id === server) ?? null, host, content });

  return (
    <ProposalFile
      name={name}
      server={server}
      content={content}
      onChange={setText}
      proposed={{ edited: text !== null }}
      onRegenerate={() => setText(null)}
      blockers={problems}
      warnings={templateWarnings(template, host)}
      side={
        <>
          <ProjectCard name={name} onName={setName} server={server} onServer={setServer} servers={servers} compact />
          <Card>
            <CardHeader title="Domain" titleAs="h3" description={template.requiresDomain === undefined ? "Optional, but nobody can open the app without one." : `Required: ${template.requiresDomain}`} />
            <CardBody>
              <TextField
                id="template-host"
                label="Domain"
                required={template.requiresDomain !== undefined}
                optional={template.requiresDomain === undefined}
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="app.example.com"
                autoComplete="off"
                mono
                error={hostIssue(host) ?? undefined}
                hint="Point its DNS at the server first: the proxy gets the certificate when the domain answers."
              />
              <GeneratedHost publicUrl={publicUrl} project={name} service={template.id} value={host} onUse={setHost} />
            </CardBody>
          </Card>
          {template.data !== undefined && support !== undefined && (
            <Card>
              <CardHeader title="Backups" titleAs="h3" description={backupNote(support)} />
            </Card>
          )}
          <Card>
            <CardHeader title="After it is created" titleAs="h3" description={template.after} />
          </Card>
        </>
      }
    />
  );
}
