"use client";

import { TextField } from "@/components/forms/fields";
import { hostIssue, imageIssue, portIssue, type ImageInput } from "@/lib/new-project-wizard-core";

/** The image door's form: which image, on which port, probed how, and under which domain. Each field says what is wrong as it is typed. */
export function ImageStep({ input, onChange, host, onHost }: { input: ImageInput; onChange: (next: ImageInput) => void; host: string; onHost: (host: string) => void }) {
  const touched = input.image !== "";
  return (
    <div className="grid max-w-2xl gap-4">
      <TextField id="image" label="Image" required value={input.image} onChange={(image) => onChange({ ...input, image })} placeholder="traefik/whoami:v1.10.3" mono error={touched ? (imageIssue(input.image) ?? undefined) : undefined} help="A public image: the tag matters, :latest is moving." />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField id="image-port" label="Port" required inputMode="numeric" value={input.port} onChange={(port) => onChange({ ...input, port })} error={portIssue(input.port) ?? undefined} help="The port the container listens on." />
        <TextField id="image-health" label="Health path" optional value={input.healthPath} onChange={(healthPath) => onChange({ ...input, healthPath })} placeholder="/healthz" help="Empty: the port only has to accept a connection." />
      </div>
      <TextField id="image-host" label="Domain" optional value={host} onChange={onHost} placeholder="app.example.com" error={hostIssue(host) ?? undefined} help="Point its DNS at the server first: the proxy gets the certificate when the domain answers." />
    </div>
  );
}
