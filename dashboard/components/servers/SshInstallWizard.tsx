"use client";

import { ChevronRightIcon, CircleCheckIcon, CircleIcon, KeyRoundIcon, LoaderCircleIcon, ShieldCheckIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { hostFingerprintAction, installOverSshAction, upgradeAgentOverSshAction, type FieldErrors, type InstallResult, type InstallValues } from "@/app/server-install-actions";
import { HostKeyConfirm, InstallFailure, InstallSuccess, Stepper, SuccessCard, WhatThisDoes, WizardCard } from "@/components/servers/install";
import { Points } from "@/components/servers/parts";
import { SshLoginFields } from "@/components/servers/SshLoginFields";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, TextField } from "@/components/ui/form";
import { cn } from "@/lib/utils";

type WizardStep = "connect" | "confirm" | "install";

const EMPTY: InstallValues = { host: "", port: "22", username: "root", authKind: "key", privateKey: "", passphrase: "", password: "", sudoPassword: "", name: "", agentPort: "7443", openFirewall: true };

const STEPS: { id: WizardStep; label: string }[] = [
  { id: "connect", label: "Connect" },
  { id: "confirm", label: "Confirm" },
  { id: "install", label: "Install" },
];

// What happens during the install, in order. The list estimates which one runs; none is shown done before the server answers.
const STAGES = ["Checking the server", "Uploading the agent", "Installing and starting it", "Connecting to it"];
const STAGE_SECONDS = 7;

const UPGRADE_NOTES = [
  "Uploads the agent this dashboard carries and checks its checksum on the server.",
  "Replaces the installed agent and restarts it. Services keep running: the containers are not touched.",
  "Keeps the agent's address, port, secrets, certificate authority, project files and jobs.",
  "If the new version does not start, the previous one is put back.",
  "Issues a new client certificate for this dashboard and stores it.",
];

export interface UpgradeTarget {
  serverId: string;
  /** The address the dashboard reaches the server by, offered as the SSH address. */
  host: string;
}

/** What an import file already says about a server that has no agent yet. */
export interface InstallPrefill {
  name?: string;
  host?: string;
  port?: string;
  user?: string;
}

/** Install (or, with `upgrade`, update) the agent over SSH: log in, confirm the host key, install; the login is never kept. */
export function SshInstallWizard({ upgrade, prefill }: { upgrade?: UpgradeTarget; prefill?: InstallPrefill }) {
  const [values, setValues] = useState<InstallValues>({ ...EMPTY, host: upgrade?.host ?? prefill?.host ?? "", port: prefill?.port ?? EMPTY.port, username: prefill?.user ?? EMPTY.username, name: prefill?.name ?? EMPTY.name });
  const [upgraded, setUpgraded] = useState<string | null>(null);
  const [step, setStep] = useState<WizardStep>("connect");
  const [fingerprint, setFingerprint] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [result, setResult] = useState<InstallResult | null>(null);
  const [pending, start] = useTransition();
  const [seconds, setSeconds] = useState(0);
  const set = <K extends keyof InstallValues>(key: K, value: InstallValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const forget = () => setValues((v) => ({ ...v, privateKey: "", passphrase: "", password: "", sudoPassword: "" }));

  // The progress estimate advances while the install request is out.
  const installing = pending && step === "install";
  useEffect(() => {
    if (!installing) return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [installing]);

  function check() {
    setProblem(null);
    const local: FieldErrors = {};
    if (values.host.trim() === "") local.host = "Enter the server's address.";
    if (values.authKind === "key" && values.privateKey.trim() === "") local.privateKey = "Paste a private key.";
    if (values.authKind === "password" && values.password === "") local.password = "Enter the password.";
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    start(async () => {
      const r = await hostFingerprintAction(values.host, values.port);
      if (!r.ok) {
        setErrors(r.errors ?? {});
        setProblem(r.message);
        return;
      }
      setFingerprint(r.fingerprint);
      setStep("confirm");
    });
  }

  function install(force = false) {
    setStep("install");
    setResult(null);
    setSeconds(0);
    start(async () => {
      if (upgrade) {
        const r = await upgradeAgentOverSshAction(upgrade.serverId, values, fingerprint, { force });
        if (r.ok) {
          setUpgraded(r.version);
          forget();
        } else setResult(r);
        return;
      }
      const r = await installOverSshAction(values, fingerprint);
      setResult(r);
      // The login is spent: nothing secret stays in memory once the server is registered.
      if (r.ok) forget();
    });
  }

  function backToForm() {
    if (result && !result.ok && result.errors) setErrors(result.errors);
    setStep("connect");
    setResult(null);
    setProblem(null);
  }

  const failed = result && !result.ok ? result : null;
  if (upgraded !== null && upgrade) {
    return (
      <SuccessCard
        title="Agent updated"
        actions={
          <Button variant="primary" asChild>
            <Link href={`/servers/${encodeURIComponent(upgrade.serverId)}`}>Open the server</Link>
          </Button>
        }
      >
        The agent now runs version <span className="font-mono text-fg">{upgraded}</span> and answers over mutual TLS. Its services and jobs were not interrupted.
      </SuccessCard>
    );
  }
  if (result?.ok) return <InstallSuccess serverId={result.serverId} notes={result.notes} />;

  const stage = Math.min(Math.floor(seconds / STAGE_SECONDS), STAGES.length - 1);
  const title =
    step === "connect" ? (upgrade ? "Log in to update the agent" : "Connect to the server") : step === "confirm" ? "Is this your server?" : failed ? (upgrade ? "The update did not finish" : "The install did not finish") : upgrade ? "Updating the agent" : "Installing the agent";
  const description =
    step === "connect"
      ? upgrade
        ? "Keelson logs in over SSH once, replaces the agent, and forgets the login. Its settings, projects and secrets are kept."
        : "Keelson logs in over SSH once, installs the agent, and forgets the login."
      : step === "confirm"
        ? "Nothing has been sent to the server yet: only its public host key was read."
        : !result
          ? "This takes about half a minute."
          : undefined;

  const footer =
    step === "connect" ? (
      <Button type="button" variant="primary" onClick={check} loading={pending}>
        <KeyRoundIcon />
        Check the server
      </Button>
    ) : step === "confirm" ? (
      <div className="flex w-full flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" onClick={() => setStep("connect")}>
          Back
        </Button>
        <Button type="button" variant="primary" onClick={() => install()}>
          <ShieldCheckIcon />
          {upgrade ? "This is my server, update the agent" : "This is my server, install the agent"}
        </Button>
      </div>
    ) : undefined;

  return (
    <WizardCard stepper={<Stepper steps={STEPS} current={step} />} title={title} description={description} footer={footer}>
      {step === "connect" && (
        <>
          {problem && (
            <Callout tone="danger" title="Could not reach the server">
              {problem}
            </Callout>
          )}
          <SshLoginFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} purpose={upgrade ? "this update" : "this install"} />
          {!upgrade && (
            <>
              <TextField id="server-name" label="Name" optional value={values.name} onChange={(e) => set("name", e.target.value)} error={errors.name} placeholder={values.host || "my-server"} hint="How this server is called here. Defaults to the address." />
              <details className="group">
                <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-[13px] font-medium text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
                  <ChevronRightIcon aria-hidden className="size-4 transition-transform group-open:rotate-90" />
                  Advanced options
                </summary>
                <div className="mt-4 grid gap-4 border-l-2 border-line pl-4">
                  <TextField id="agent-port" label="Agent port" inputMode="numeric" value={values.agentPort} onChange={(e) => set("agentPort", e.target.value)} error={errors.agentPort} hint="Where the agent listens for this dashboard (mutual TLS)." className="max-w-48" mono />
                  <CheckboxField id="opt-firewall" label="Open the agent port in the firewall (ufw) for this dashboard" checked={values.openFirewall} onCheckedChange={(v) => set("openFirewall", v === true)} hint="Only this dashboard's address, only that port, and only if ufw is active." />
                </div>
              </details>
            </>
          )}
          {upgrade ? (
            <section className="rounded-xl bg-raised/50 p-4 shadow-[inset_0_0_0_1px_var(--line)]">
              <h3 className="mb-2.5 text-[13px] font-semibold">What this does</h3>
              <Points items={UPGRADE_NOTES} />
            </section>
          ) : (
            <WhatThisDoes ssh />
          )}
        </>
      )}
      {step === "confirm" && <HostKeyConfirm host={values.host} port={values.port} fingerprint={fingerprint} />}
      {step === "install" && !result && (
        <ol className="grid gap-3" aria-live="polite">
          {STAGES.map((label, i) => (
            <li key={label} className={cn("flex items-center gap-3 text-[13px]", i > stage && "text-faint")}>
              {i === stage ? <LoaderCircleIcon aria-hidden className="size-4 animate-spin text-accent-text" /> : i < stage ? <CircleCheckIcon aria-hidden className="size-4 text-faint" /> : <CircleIcon aria-hidden className="size-4 text-line-strong" />}
              {label}
            </li>
          ))}
        </ol>
      )}
      {failed && (
        <InstallFailure message={failed.message} stage={failed.stage} agentPort={values.agentPort} title={upgrade ? "The agent was not updated" : undefined}>
          {failed.stage === "hostkey" ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setFingerprint("");
                backToForm();
              }}
            >
              Start over
            </Button>
          ) : (
            <>
              <Button type="button" size="sm" variant="ghost" onClick={backToForm}>
                Back
              </Button>
              {failed.busy && failed.busy.length > 0 && (
                <>
                  <ul className="w-full list-disc pl-5 text-[13px]">
                    {failed.busy.map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                  <Button type="button" size="sm" variant="danger" onClick={() => install(true)}>
                    Update anyway
                  </Button>
                </>
              )}
              {!failed.busy && (failed.stage === "install" || failed.stage === "upload" || failed.stage === "verify" || failed.stage === "connect") && (
                <Button type="button" size="sm" variant="primary" onClick={() => install()}>
                  Try again
                </Button>
              )}
            </>
          )}
        </InstallFailure>
      )}
    </WizardCard>
  );
}
