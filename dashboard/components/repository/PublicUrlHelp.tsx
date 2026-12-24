"use client";

import { useId, useState, type ReactNode } from "react";
import { Step, Steps } from "@/components/connections/parts";
import { Disclosure } from "@/components/ui/disclosure";
import { Code, CodeBlock } from "@/components/ui/code";
import { TextField } from "@/components/ui/form";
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
    <div className="grid min-w-0 gap-5 text-[13px] leading-5">
      <p className="text-muted">{why}</p>
      <Steps>
        <Step>
          <p className="mb-3 font-medium text-fg">Choose the address</p>
          <TextField
            id={`${id}-domain`}
            label="Your domain"
            hint="A name you own, such as keelson.example.com. Point a DNS record (type A) for it at this machine, and keep ports 80 and 443 open: that is how the certificate is issued."
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="keelson.example.com"
            error={typed.trim() !== "" && domain === null ? "Give the name only: letters, digits, dots and dashes, with at least one dot (no https://, no port)." : undefined}
            autoCapitalize="none"
            autoCorrect="off"
            mono
            className="max-w-sm"
          />
        </Step>
        <Step>
          <p className="mb-3 font-medium text-fg">Run this on the machine that hosts the dashboard</p>
          {/* min-w-0 grid track: a long command scrolls inside its block instead of widening the page */}
          <div className="grid min-w-0">
            {domain ? (
              <CodeBlock value={installWithDomain(domain)} label="the command" />
            ) : (
              <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-faint">The command appears here once you type your domain.</p>
            )}
          </div>
          <p className="mt-2 text-muted">It keeps your data and puts Caddy in front, which gets and renews the certificate. Then open the dashboard at the new address.</p>
        </Step>
      </Steps>
      <Disclosure variant="inline" summary="I already have my own https proxy" contentClassName="pt-2 pl-5.5">
        <p className="text-muted">
          Add <Code>KEELSON_PUBLIC_URL=https://keelson.example.com</Code> to <Code>{INSTALL_DIR}/dashboard.env</Code>, then run <Code>docker compose up -d</Code> in{" "}
          <Code>{INSTALL_DIR}</Code>.
        </p>
      </Disclosure>
      {without !== undefined && <p className="text-muted">{without}</p>}
    </div>
  );
}
