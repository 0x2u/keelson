"use client";

import type { ReactNode } from "react";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { TextField } from "@/components/ui/form";
import { hostIssue, imageIssue, portIssue, type ImageInput } from "@/lib/new-project-wizard-core";

/** The image door's form: which image, on which port, probed how, and under which domain. Each field says what is wrong as it is typed. */
export function ImageStep({ input, onChange, host, onHost, hostHelp }: { input: ImageInput; onChange: (next: ImageInput) => void; host: string; onHost: (host: string) => void; hostHelp?: ReactNode }) {
  const touched = input.image !== "";
  return (
    <Card>
      <CardHeader title="The image" titleAs="h3" description="A public image runs as it is: no build, no repository." />
      <CardBody className="grid gap-4 sm:grid-cols-2">
        <TextField
          id="image"
          label="Image"
          className="sm:col-span-2"
          value={input.image}
          onChange={(e) => onChange({ ...input, image: e.target.value })}
          placeholder="traefik/whoami:v1.10.3"
          autoComplete="off"
          autoFocus
          mono
          error={touched ? (imageIssue(input.image) ?? undefined) : undefined}
          hint="A public image: the tag matters, :latest is moving."
        />
        <TextField id="image-port" label="Port" inputMode="numeric" value={input.port} onChange={(e) => onChange({ ...input, port: e.target.value })} autoComplete="off" mono error={portIssue(input.port) ?? undefined} hint="The port the container listens on." />
        <TextField id="image-health" label="Health path" optional value={input.healthPath} onChange={(e) => onChange({ ...input, healthPath: e.target.value })} placeholder="/healthz" autoComplete="off" mono hint="Empty: the port only has to accept a connection." />
        <TextField
          id="image-host"
          label="Domain"
          optional
          className="sm:col-span-2"
          value={host}
          onChange={(e) => onHost(e.target.value)}
          placeholder="app.example.com"
          autoComplete="off"
          mono
          error={hostIssue(host) ?? undefined}
          hint="Point its DNS at the server first: the proxy gets the certificate when the domain answers."
        />
        {hostHelp && <div className="sm:col-span-2">{hostHelp}</div>}
      </CardBody>
    </Card>
  );
}
