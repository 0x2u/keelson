"use client";

import { DownloadIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { importBundleAction, type InstallResult } from "@/app/server-install-actions";
import { InstallFailure, InstallSuccess, WhatThisDoes, WizardCard } from "@/components/servers/install";
import { Step } from "@/components/servers/parts";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code";
import { Segmented, TextAreaField, TextField } from "@/components/ui/form";

const PORT = "7443";

/** For a server the dashboard has no SSH access to: the operator runs the installer and pastes what it prints. */
export function ManualInstall() {
  const [arch, setArch] = useState<"amd64" | "arm64">("amd64");
  const [host, setHost] = useState("");
  const [bundle, setBundle] = useState("");
  const [name, setName] = useState("");
  const [result, setResult] = useState<InstallResult | null>(null);
  const [pending, start] = useTransition();

  const file = `keelson-agent-linux-${arch}`;
  const target = host.trim() || "SERVER_ADDRESS";
  const copyCommand = `scp ${file} USER@${target}:`;
  const installCommand = `chmod +x ${file} && sudo ./${file} install --host ${target} --no-enrolment-code > bundle.json`;

  function add() {
    setResult(null);
    start(async () => {
      const r = await importBundleAction(bundle, name);
      setResult(r);
      if (r.ok) setBundle("");
    });
  }

  if (result?.ok) return <InstallSuccess serverId={result.serverId} notes={result.notes} />;
  const failed = result && !result.ok ? result : null;

  return (
    <WizardCard
      title="Install the agent yourself"
      description="For a server this dashboard cannot reach over SSH. You run one command there and paste what it prints."
      footer={
        <Button type="button" variant="primary" onClick={add} loading={pending} disabled={bundle.trim() === ""}>
          Add the server
        </Button>
      }
    >
      <ol>
        <Step n={1} title="Download the agent">
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              label="Server architecture"
              value={arch}
              onChange={setArch}
              options={[
                { value: "amd64", label: "x86_64 (amd64)" },
                { value: "arm64", label: "arm64" },
              ]}
            />
            <Button asChild size="sm">
              <a href={`/api/agent-binary/${arch}`} download={file}>
                <DownloadIcon /> Download {file}
              </a>
            </Button>
          </div>
          <p className="text-xs leading-5 text-muted">
            The exact agent this dashboard installs by itself. <code className="font-mono">uname -m</code> on the server says which one you need (x86_64 or aarch64).
          </p>
        </Step>
        <Step n={2} title="Copy it to the server and install it">
          <TextField id="manual-host" label="Server address" value={host} onChange={(e) => setHost(e.target.value)} placeholder="203.0.113.10 or server.example.com" hint="The address this dashboard will use to reach the agent. It fills the commands below." className="max-w-md" mono />
          <CodeBlock value={copyCommand} label="the scp command" />
          <CodeBlock value={installCommand} label="the install command" />
          <p className="text-xs leading-5 text-muted">
            The installer prints the connection bundle (JSON) on its standard output, which the command saves in <code className="font-mono">bundle.json</code>. Its progress goes to your terminal.
          </p>
        </Step>
        <Step n={3} title="Open the agent's port">
          <p className="text-[13px] leading-5 text-muted">
            If the server has a firewall, allow this dashboard&apos;s address to reach TCP port <code className="font-mono text-fg">{PORT}</code>, for example <code className="font-mono text-fg">sudo ufw allow from DASHBOARD_IP to any port {PORT} proto tcp</code>. Only a client with the certificate in the bundle is accepted.
          </p>
        </Step>
        <Step n={4} title="Paste the bundle" last>
          {failed && <InstallFailure message={failed.message} stage={failed.stage} agentPort={PORT} />}
          <TextAreaField
            id="bundle"
            label="Contents of bundle.json"
            value={bundle}
            onChange={(e) => setBundle(e.target.value)}
            rows={8}
            autoComplete="off"
            spellCheck={false}
            mono
            placeholder='{ "version": 1, "name": "…", "url": "https://…", … }'
            hint={
              <>
                It holds the agent&apos;s secrets and a client key. It is saved here encrypted and never shown again. Delete the file on the server afterwards: <code className="font-mono">shred -u bundle.json</code>.
              </>
            }
          />
          <TextField id="manual-name" label="Name" optional value={name} onChange={(e) => setName(e.target.value)} placeholder="Defaults to the name in the bundle" error={failed?.errors?.name} className="max-w-md" />
        </Step>
      </ol>
      <WhatThisDoes />
    </WizardCard>
  );
}
