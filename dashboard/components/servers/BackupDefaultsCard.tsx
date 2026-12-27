"use client";

import { useState } from "react";
import { toast } from "sonner";
import { setBackupDefaultsAction } from "@/app/backup-defaults-actions";
import { SaveProblems, StringListField } from "@/components/config/FormParts";
import { toastSaved } from "@/components/config/saved-toast";
import { useOpAction } from "@/components/kit/actions";
import { MakeKeyButton } from "@/components/projects/MakeKeyButton";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardFooter, CardHeader } from "@/components/ui/card";
import { SelectField } from "@/components/ui/form";
import { KEY_FILE } from "@/lib/age-key-core";
import { AGE_RECIPIENT } from "@/lib/service-edit-core";

/** The key and destination of the databases of a server whose backups name none (`platform.backups`). */
export function BackupDefaultsCard({ serverId, baseHash, recipients, destination, written, connections, canDeploy }: { serverId: string; baseHash: string; recipients: string[]; destination: string; written: string; connections: string[]; canDeploy: boolean }) {
  const save = useOpAction();
  const [keys, setKeys] = useState(recipients);
  const [made, setMade] = useState("");
  const [to, setTo] = useState(destination);
  const typed = keys.map((k) => k.trim()).filter(Boolean);
  const bad = typed.filter((k) => !AGE_RECIPIENT.test(k));
  const changed = to !== destination || typed.join() !== recipients.join();
  const options = [
    { value: "local", label: "This server's disk" },
    ...[...new Set([...connections, ...(destination !== "local" && destination !== "file" ? [destination] : [])])].map((c) => ({ value: c, label: c })),
    ...(destination === "file" ? [{ value: "file", label: written }] : []),
  ];
  return (
    <Card id="backups">
      <CardHeader title="Backups" description="The key and destination of every database here whose own backups name none. A backup is only kept encrypted: without a key it fails." />
      <CardBody className="grid gap-4">
        <StringListField
          id="backup-keys"
          label="Encrypt to"
          help="age public keys (age1…). Make one here, or paste the one of age-keygen. This server never has the secret key, and nothing can be restored without it."
          values={keys}
          onChange={setKeys}
          error={bad.length > 0 ? `Not an age public key (age1…): ${bad.join(", ")}` : undefined}
          placeholder="age1…"
          addLabel="Paste a key"
        />
        {canDeploy && recipients.length === 0 && (
          <MakeKeyButton
            onMade={(key) => {
              setKeys([key]);
              setMade(key);
            }}
          />
        )}
        <SelectField
          id="backup-destination"
          label="Where they go"
          hint={connections.length === 0 ? "Add an s3 connection to this server to send them elsewhere: a copy on the same disk is lost with it." : "A copy on the same disk is lost with it. Backups already made stay where they are."}
          value={to}
          onValueChange={setTo}
          options={options}
          disabled={typed.length === 0}
          className="max-w-md"
        />
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </CardBody>
      <CardFooter>
        <Button
          variant="primary"
          disabled={!canDeploy || !changed || bad.length > 0}
          loading={save.pending}
          onClick={() =>
            save.run(
              () => setBackupDefaultsAction(serverId, baseHash, typed, to),
              (o) => {
                toastSaved(o, typed.length > 0 ? "Backup key saved" : "Backup key removed", null);
                // The card starts over once saved, and what it said of the file goes with it.
                if (typed.includes(made)) toast.warning(`Keep ${KEY_FILE} safe`, { description: "Without it, no backup can be read.", duration: Infinity });
              },
            )
          }
        >
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}
