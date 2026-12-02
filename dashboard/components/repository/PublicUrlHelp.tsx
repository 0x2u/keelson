"use client";

import { useId, useState, type ReactNode } from "react";
import { TextField } from "@/components/forms/fields";
import { CodeBlock } from "@/components/servers/install-outcome";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cleanDomain, INSTALL_DIR, installWithDomain } from "@/lib/public-url-help-core";

/**
 * What to do when the dashboard has no https address (`KEELSON_PUBLIC_URL`): why a feature needs one, then the one thing to
 * do. Type the domain and the command comes back with it filled in, nothing to edit; the proxy of your own is one fold away.
 */
export function PublicUrlHelp({ why, without }: { why: ReactNode; without?: ReactNode }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const domain = cleanDomain(typed);

  return (
    <div className="space-y-4 text-sm">
      <p>{why}</p>
      <ol className="space-y-4">
        <li className="space-y-2">
          <p className="font-medium">1. Choose the address</p>
          <TextField
            id={`${id}-domain`}
            label="Your domain"
            help="A name you own, such as keelson.example.com. Point a DNS record (type A) for it at this machine, and keep ports 80 and 443 open: that is how the certificate is issued."
            value={typed}
            onChange={setTyped}
            placeholder="keelson.example.com"
            error={typed.trim() !== "" && domain === null ? "Give the name only: letters, digits, dots and dashes, with at least one dot (no https://, no port)." : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            mono
            className="max-w-sm"
          />
        </li>
        <li className="space-y-2">
          <p className="font-medium">2. Run this on the machine that hosts the dashboard</p>
          {/* w-0 min-w-full: the long command scrolls inside its block instead of widening the notice's grid track */}
          <div className="w-0 min-w-full">
            {domain ? <CodeBlock value={installWithDomain(domain)} label="Copy the command" /> : <p className="rounded-md border border-dashed px-3 py-2 text-muted-foreground">The command appears here once you type your domain.</p>}
          </div>
          <p className="text-muted-foreground">It keeps your data and puts Caddy in front, which gets and renews the certificate. Then open the dashboard at the new address.</p>
        </li>
      </ol>
      <Collapsible>
        <CollapsibleTrigger className="text-sm text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground">I already have my own https proxy</CollapsibleTrigger>
        <CollapsibleContent className="pt-2">
          <p>
            Add <code className="font-mono text-xs">KEELSON_PUBLIC_URL=https://keelson.example.com</code> to <code className="font-mono text-xs">{INSTALL_DIR}/dashboard.env</code>, then run{" "}
            <code className="font-mono text-xs">docker compose up -d</code> in <code className="font-mono text-xs">{INSTALL_DIR}</code>.
          </p>
        </CollapsibleContent>
      </Collapsible>
      {without !== undefined && <p className="text-muted-foreground">{without}</p>}
    </div>
  );
}
