"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { sendBackups } from "@/components/connections/send-backups";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";

/** Says that the backups of some databases are on the disk they protect against losing, with the button that also sends them to a bucket. */
export function OffsiteCallout({ server, databases, buckets, canDeploy }: { server: { id: string; name: string }; databases: string[]; buckets: string[]; canDeploy: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);

  async function send(bucket: string) {
    setPending(bucket);
    await sendBackups(server, bucket);
    setPending(null);
    router.refresh();
  }

  return (
    <Callout
      tone="warning"
      title={databases.length === 1 ? `The backups of ${databases[0]} stay on this server` : `The backups of ${databases.length} databases stay on this server`}
      actions={
        !canDeploy ? undefined : buckets.length === 0 ? (
          <Button asChild size="sm">
            <Link href="/settings/connections?add=s3">Add a bucket</Link>
          </Button>
        ) : (
          buckets.map((bucket) => (
            <Button key={bucket} type="button" size="sm" loading={pending === bucket} disabled={pending !== null} onClick={() => void send(bucket)}>
              Also send them to {bucket}
            </Button>
          ))
        )
      }
    >
      They would be lost with its disk.
    </Callout>
  );
}
