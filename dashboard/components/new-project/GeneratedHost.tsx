"use client";

import { Button } from "@/components/ui/button";
import { generatedHost } from "@/lib/dashboard-address-core";

/**
 * "Use the generated address": on a machine served at its generated name (`a-b-c-d.sslip.io`), a service with no domain can have
 * `<service>-<project>.a-b-c-d.sslip.io` with HTTPS and no DNS to set up. Nothing is offered on any other address, and nothing is
 * filled in by itself: the operator presses the button.
 */
export function GeneratedHost({ publicUrl, project, service, value, onUse }: { publicUrl: string | null; project: string; service: string; value: string; onUse: (host: string) => void }) {
  const host = generatedHost(publicUrl, project.trim() === "" ? service : project.trim(), service);
  if (host === null || value.trim().toLowerCase() === host) return null;
  return (
    <p className="text-xs leading-5 text-muted" data-testid="generated-host">
      No domain yet?{" "}
      <Button type="button" variant="ghost" size="sm" className="h-auto px-1 py-0 font-mono text-xs" onClick={() => onUse(host)}>
        Use {host}
      </Button>{" "}
      HTTPS, with no DNS to set up.
    </p>
  );
}
