"use client";

import { InfoIcon, KeyRoundIcon, ShieldCheckIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteServerAction } from "@/app/actions";
import { hostFingerprintAction, type FieldErrors, type InstallValues } from "@/app/server-install-actions";
import { previewUninstallAction, uninstallAgentAction, type UninstallPreview, type UninstallResult } from "@/app/server-uninstall-actions";
import { ConfirmDialog, toastActionError } from "@/components/kit/actions";
import { HostKeyConfirm, Stepper, SuccessCard, WizardCard } from "@/components/servers/install";
import { SshLoginFields } from "@/components/servers/SshLoginFields";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, ChoiceCards } from "@/components/ui/form";
import type { UninstallReport } from "@/lib/ssh-install-core";
import { toastCopy } from "@/lib/toast-core";

type WizardStep = "connect" | "confirm" | "review" | "done";
type Preview = Extract<UninstallPreview, { ok: true }>;

const EMPTY: InstallValues = { host: "", port: "22", username: "root", authKind: "key", privateKey: "", passphrase: "", password: "", sudoPassword: "", name: "", agentPort: "7443", openFirewall: true };

const STEPS = [
  { id: "connect", label: "Connect" },
  { id: "confirm", label: "Confirm" },
  { id: "review", label: "Review" },
] as const;

function Lines({ title, items, empty, tone }: { title: string; items: string[]; empty: string; tone?: "danger" }) {
  return (
    <div className="rounded-xl bg-raised/40 p-4 shadow-[inset_0_0_0_1px_var(--line)]">
      <p className={tone === "danger" ? "mb-2 text-[13px] font-semibold text-danger-text" : "mb-2 text-[13px] font-semibold"}>{title}</p>
      {items.length === 0 ? (
        <p className="text-[13px] text-muted">{empty}</p>
      ) : (
        <ul className="space-y-1 font-mono text-xs leading-5 text-muted">
          {items.map((line) => (
            <li key={line} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The containers an uninstall leaves running: said before and after, because it is what the operator cares about. */
function ContainersNotice({ containers, past }: { containers: string[]; past: boolean }) {
  if (containers.length === 0) return null;
  return (
    <Callout tone="info" title={`${containers.length} container${containers.length === 1 ? "" : "s"} of your services ${past ? "keep" : "will keep"} running`}>
      The agent only manages them: they are not stopped or removed, and the sites they serve stay up. Nothing deploys or restarts them any more.
      <ul className="mt-2 space-y-0.5 font-mono text-xs text-fg">
        {containers.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </Callout>
  );
}

function Outcome({ report, forget, stillAnswering, serverId, serverName }: { report: UninstallReport; forget: boolean; stillAnswering: boolean; serverId: string; serverName: string }) {
  const [pending, start] = useTransition();
  const settings = `/servers/${encodeURIComponent(serverId)}/settings`;
  return (
    <SuccessCard
      title={report.installed ? "The agent was removed" : "There was no agent on this server"}
      actions={
        forget ? (
          <>
            <Button
              type="button"
              variant="danger"
              loading={pending}
              onClick={() =>
                start(async () => {
                  const refused = await deleteServerAction(serverId);
                  if (refused?.error) {
                    toastActionError(toastCopy.failed("removed", serverName), refused.error);
                    return;
                  }
                  toast.success(toastCopy.removed(serverName));
                })
              }
            >
              Remove {serverName} from the dashboard
            </Button>
            <Button asChild variant="ghost">
              <Link href={settings}>Keep it for now</Link>
            </Button>
          </>
        ) : (
          <Button asChild variant="primary">
            <Link href={settings}>Open the server&apos;s settings</Link>
          </Button>
        )
      }
    >
      {forget ? `Last step: remove ${serverName} from this dashboard, which has nothing left to talk to.` : "The server is still registered here and will show as unreachable. Remove it from its settings when you are done."}
      <div className="mt-4 grid gap-4 text-fg">
        {stillAnswering && (
          <Callout tone="warning" title="Something still answers at the agent's address">
            The agent was removed, but a program still replies on that address. Check what listens on the agent&apos;s port, for example with <code className="font-mono text-xs">ss -ltnp</code>.
          </Callout>
        )}
        {report.problems.length > 0 && (
          <Callout tone="danger" title="Some steps failed">
            The agent is stopped and removed, but: <span className="mt-1 block">{report.problems.join(" · ")}</span>
          </Callout>
        )}
        <ContainersNotice containers={report.containers} past />
        {(report.removed.length > 0 || report.kept.length > 0) && (
          <div className="grid gap-4 sm:grid-cols-2">
            {report.removed.length > 0 && <Lines title="Removed" items={report.removed} empty="" />}
            {report.kept.length > 0 && <Lines title="Left in place" items={report.kept} empty="" />}
          </div>
        )}
      </div>
    </SuccessCard>
  );
}

/**
 * Removes the agent from a server over SSH: log in once, confirm the host key, see what would be removed and what would
 * stay, choose, confirm by typing the server's name. The login is used for these calls only and never stored.
 */
export function UninstallWizard({ serverId, serverName, host }: { serverId: string; serverName: string; host: string }) {
  const [values, setValues] = useState<InstallValues>({ ...EMPTY, host });
  const [step, setStep] = useState<WizardStep>("connect");
  const [fingerprint, setFingerprint] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [purge, setPurge] = useState(false);
  const [purgeOperatorFiles, setPurgeOperatorFiles] = useState(false);
  const [forget, setForget] = useState(true);
  const [force, setForce] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [done, setDone] = useState<Extract<UninstallResult, { ok: true }> | null>(null);
  const [pending, start] = useTransition();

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

  function look() {
    setProblem(null);
    start(async () => {
      const r = await previewUninstallAction(serverId, values, fingerprint);
      if (!r.ok) {
        setErrors(r.errors ?? {});
        setProblem(r.message);
        setStep(r.errors || r.stage === "auth" || r.stage === "connect" || r.stage === "sudo" || r.stage === "hostkey" ? "connect" : "confirm");
        return;
      }
      setPreview(r);
      setBusy(r.busy);
      setStep("review");
    });
  }

  function remove() {
    setProblem(null);
    setRemoveError(null);
    start(async () => {
      const r = await uninstallAgentAction(serverId, values, fingerprint, { purge, force, purgeOperatorFiles: purge && purgeOperatorFiles });
      if (!r.ok) {
        // The confirmation is open: the failure shows inside it.
        setRemoveError(r.message);
        setBusy(r.busy ?? []);
        return;
      }
      setValues((v) => ({ ...v, privateKey: "", passphrase: "", password: "", sudoPassword: "" }));
      setRemoveOpen(false);
      setDone(r);
      setStep("done");
    });
  }

  if (step === "done" && done) return <Outcome report={done.report} forget={forget} stillAnswering={done.stillAnswering} serverId={serverId} serverName={serverName} />;
  const report = preview ? (purge ? preview.purge : preview.keep) : null;
  const canRemove = busy.length === 0 || force;
  const stepper = <Stepper steps={STEPS} current={step === "done" ? "review" : step} />;

  if (step === "connect") {
    return (
      <WizardCard
        stepper={stepper}
        title="Log in to remove the agent"
        description="Keelson logs in over SSH once, removes the agent, and forgets the login. Your services' containers are not touched."
        footer={
          <Button type="button" variant="primary" onClick={check} loading={pending}>
            <KeyRoundIcon /> Check the server
          </Button>
        }
      >
        {problem && (
          <Callout tone="danger" title="Could not reach the server">
            {problem}
          </Callout>
        )}
        <SshLoginFields values={values} errors={errors} onChange={(patch) => setValues((v) => ({ ...v, ...patch }))} purpose="this uninstall" />
      </WizardCard>
    );
  }

  if (step === "confirm") {
    return (
      <WizardCard
        stepper={stepper}
        title="Is this your server?"
        description="Nothing has been sent to the server yet: only its public host key was read."
        footer={
          <div className="flex w-full flex-wrap justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setStep("connect")} disabled={pending}>
              Back
            </Button>
            <Button type="button" variant="primary" onClick={look} loading={pending}>
              <ShieldCheckIcon /> This is my server, show what would be removed
            </Button>
          </div>
        }
      >
        {problem && (
          <Callout tone="danger" title="Could not look at the server">
            {problem}
          </Callout>
        )}
        <HostKeyConfirm host={values.host} port={values.port} fingerprint={fingerprint} />
      </WizardCard>
    );
  }

  if (!preview || !report) return null;
  return (
    <WizardCard
      stepper={stepper}
      title="What will happen"
      description="Nothing has been changed yet."
      footer={
        <div className="flex w-full flex-wrap justify-between gap-2">
          <Button type="button" variant="ghost" onClick={() => setStep("confirm")} disabled={pending}>
            Back
          </Button>
          {report.installed ? (
            <ConfirmDialog
              open={removeOpen}
              onOpenChange={(next) => {
                if (next) setRemoveError(null);
                setRemoveOpen(next);
              }}
              trigger={
                <Button type="button" variant="danger" disabled={!canRemove || pending}>
                  <Trash2Icon /> Remove the agent
                </Button>
              }
              title={`Remove the agent from ${serverName}?`}
              description={
                purge
                  ? "Stops the agent and deletes everything Keelson installed on the server: the project files, secrets, certificates, history, the firewall rule and the account. A new install starts from nothing. Your services' containers are not touched."
                  : "Stops and removes the agent. The project files, secrets, certificates and history stay, so installing the agent again picks up where this one stopped. Your services' containers are not touched."
              }
              confirmLabel="Remove the agent"
              destructive
              typeToConfirm={serverName}
              pending={pending}
              error={removeError}
              onConfirm={remove}
            />
          ) : (
            <Button asChild>
              <Link href={`/servers/${encodeURIComponent(serverId)}/settings`}>Back to the settings</Link>
            </Button>
          )}
        </div>
      }
    >
      {problem && (
        <Callout tone="danger" title={busy.length > 0 ? "The agent is busy" : "The agent was not removed"}>
          {problem}
        </Callout>
      )}
      {!report.installed ? (
        <Callout tone="info" icon={<InfoIcon />} title="No agent found on this server">
          Nothing of Keelson&apos;s is installed there (or it was removed already). You can still remove the server from this dashboard.
        </Callout>
      ) : (
        <>
          <ContainersNotice containers={report.containers} past={false} />
          {!preview.agentReachable && report.service && (
            <Callout tone="warning" title="The agent does not answer">
              This dashboard cannot ask it whether a deployment is running. If one was started a moment ago, removing the agent now would interrupt it.
            </Callout>
          )}
          {busy.length > 0 && (
            <Callout tone="warning" title="The agent is busy right now">
              {busy.join(", ")}. Stopping the agent would interrupt {busy.length === 1 ? "it" : "them"}: a deployment can be left half done. Wait for it to finish.
              <CheckboxField id="force" label="Uninstall anyway" checked={force} onCheckedChange={(v) => setForce(v === true)} className="mt-3 text-fg" />
            </Callout>
          )}
          <ChoiceCards
            label="How much to remove"
            value={purge ? "all" : "agent"}
            onChange={(v) => setPurge(v === "all")}
            options={[
              { value: "agent", title: "The agent only", description: "Keeps the project files, secrets, certificates and history, so installing the agent again picks up where this one stopped." },
              { value: "all", title: "Everything Keelson installed", description: "Also deletes the project files, secrets, certificates, history, the firewall rule and the account. A new install starts from nothing." },
            ]}
          />
          {purge && <CheckboxField id="purge-operator-files" label="Also delete the files I added to /etc/keelson (listed under Stays: database passwords, tokens)" checked={purgeOperatorFiles} onCheckedChange={(v) => setPurgeOperatorFiles(v === true)} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Lines title="Will be removed" items={report.removed} empty="Nothing." tone="danger" />
            <Lines title="Stays" items={report.kept} empty="Nothing is left behind." />
          </div>
          <CheckboxField id="forget" label="Then remove this server from the dashboard" checked={forget} onCheckedChange={(v) => setForget(v === true)} hint="Without the agent there is nothing for the dashboard to talk to. It is the last step, after you have read what was done." />
        </>
      )}
    </WizardCard>
  );
}
