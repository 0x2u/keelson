"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { createConnectionAction, rotateConnectionAction, testConnectionAction, updateConnectionAction } from "@/app/connections-actions";
import { ConnectionFields } from "@/components/connections/ConnectionFields";
import { GithubConnectForm } from "@/components/connections/GithubConnectForm";
import { TelegramConnect } from "@/components/connections/TelegramConnect";
import { TypeIcon } from "@/components/connections/parts";
import { reportOutcome } from "@/components/connections/report";
import { sendBackups } from "@/components/connections/send-backups";
import { StepUpAction, toastActionError } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, Field, SelectField, TextField } from "@/components/ui/form";
import type { ConnectionType } from "@/contract/types";
import { draftOf, emptyDraft, messagesByField, messagesOfRefusal, submission, type Draft } from "@/lib/connection-form-core";
import { connectionRef, type AssignableServer, type ConnectionRow, type GithubStart } from "@/lib/connections-core";

/** What a dialog is opened for: a new connection of one of these types, or the one in `row`. */
export type ConnectionDialogProps = { onClose: () => void; onDone?: (ref: string) => void } & (
  | {
      mode: "create";
      /** The types that may be added here (the registry's, or those a slot accepts). */
      types: ConnectionType[];
      servers: AssignableServer[];
      initialType?: string;
      /** Servers ticked at first: the server a picker is opened for. */
      assignTo?: string[];
      /** From `githubStart()`: when present, adding a GitHub connection uses GitHub's own flow instead of the manual fields. */
      github?: GithubStart;
    }
  | { mode: "edit"; type: ConnectionType; row: ConnectionRow }
);

const sameFields = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/** Says how the test of a connection just added went, and whether it passed. The connection is kept either way. */
async function sendTest(type: string, name: string): Promise<boolean> {
  const r = await testConnectionAction({ type, name }).catch(() => null);
  if (!r?.ok) toastActionError(`Could not test ${type}/${name}`, r?.error ?? "The request failed before the dashboard answered.");
  else if (r.value.ok) toast.success(type === "s3" ? "The bucket works" : "Test message sent", { description: r.value.detail });
  else toast.error(`${type}/${name} failed its test`, { description: r.value.detail });
  return Boolean(r?.ok && r.value.ok);
}

/** The types tested as soon as they are added. */
const TESTED_AT_ONCE: Record<string, string> = { slack_webhook: "Add and send a test", s3: "Add and test" };

/** The servers ticked at first: a bucket is for the backups of every server, the other types say nothing of who needs them. */
const firstServers = (type: string, servers: readonly AssignableServer[], assignTo?: string[]): string[] => assignTo ?? (type === "s3" ? servers.filter((s) => s.reachable).map((s) => s.id) : []);

/** The name proposed for a type: a bucket is there for the backups. */
const firstName = (type: string): string => (type === "s3" ? "backups" : "");

/**
 * Adds or edits a connection. The form is generated from the registry's description of the type; a secret already held is
 * replaced, never shown. Adding can assign the connection to servers at once; each server is pushed in turn and the result says
 * which one did not take it.
 */
export function ConnectionDialog(props: ConnectionDialogProps) {
  const router = useRouter();
  const base = useId();
  const creating = props.mode === "create";
  const [typeName, setTypeName] = useState(creating ? (props.initialType ?? (props.types.find((t) => t.name === "telegram") ?? props.types[0])?.name ?? "") : props.type.name);
  const type = creating ? props.types.find((t) => t.name === typeName) : props.type;
  const [draft, setDraft] = useState<Draft>(() => (props.mode === "edit" ? draftOf(props.row, props.type) : { ...emptyDraft(), name: firstName(typeName) }));
  const [chosen, setChosen] = useState<string[]>(creating ? firstServers(typeName, props.servers, props.assignTo) : []);
  const [sendsBackups, setSendsBackups] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [manual, setManual] = useState(false);

  if (!type) return null;

  function close(open: boolean) {
    if (!open && !pending) props.onClose();
  }

  const pickType = (v: string) => {
    setTypeName(v);
    setManual(false);
    setDraft({ ...emptyDraft(), name: draft.name === firstName(typeName) ? firstName(v) : draft.name });
    if (creating) setChosen(firstServers(v, props.servers, props.assignTo));
    setErrors({});
    setSubmitted(false);
    setFailure(null);
  };
  const typeSelect =
    creating && props.types.length > 1 ? (
      <SelectField
        id={`${base}-type`}
        label="Type"
        value={typeName}
        onValueChange={pickType}
        options={props.types.map((t) => ({
          value: t.name,
          label: (
            <span className="flex items-center gap-2">
              <TypeIcon type={t.name} size="sm" className="size-5 rounded-md [&_svg]:size-3" />
              <span className="font-mono">{t.name}</span>
            </span>
          ),
          hint: t.summary,
        }))}
      />
    ) : null;

  const githubFlow = creating && props.github !== undefined && type.name === "github";

  // GitHub is connected through its own flow: one button, no field to fill. The manual form stays one click away.
  if (githubFlow && !manual && props.github) {
    return (
      <Dialog open onOpenChange={close}>
        <DialogContent size="lg">
          <DialogHeader
            title="Add a connection"
            description="Connect GitHub to build and deploy from your repositories. Keelson creates the GitHub App for you and asks you to approve it on GitHub."
          />
          <DialogBody className="grid gap-5">
            {typeSelect}
            <GithubConnectForm replacing={props.github.replacing} disabledReason={props.github.disabledReason} />
          </DialogBody>
          <DialogFooter className="justify-between">
            <Button type="button" variant="link" size="sm" onClick={() => setManual(true)}>
              Enter a token or App details by hand
            </Button>
            <Button type="button" variant="ghost" onClick={() => props.onClose()}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  // So is Telegram: the token is enough, the chat is found by asking the bot.
  if (creating && type.name === "telegram" && !manual) {
    return (
      <Dialog open onOpenChange={close}>
        <TelegramConnect typeSelect={typeSelect} servers={props.servers} assignTo={props.assignTo} onManual={() => setManual(true)} onClose={props.onClose} onDone={props.onDone} />
      </Dialog>
    );
  }

  const visible = (field: string): string | undefined => (submitted ? errors[field] : undefined);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A dialog opened from a picker sits in a portal: its submit must not reach a form around the picker.
    event.stopPropagation();
    if (!type) return;
    setSubmitted(true);
    setFailure(null);
    const s = submission(type, draft, creating ? "create" : "edit");
    if (!s.ok) {
      setErrors(messagesByField(s.issues));
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const name = creating ? draft.name.trim() : props.mode === "edit" ? props.row.name : "";
      const ref = connectionRef(type.name, name);
      let result = creating
        ? await createConnectionAction({ type: type.name, name, fields: s.fields, secrets: s.secrets, ...(type.scope === "agent" && chosen.length > 0 ? { servers: chosen } : {}) })
        : undefined;
      if (props.mode === "edit") {
        // Plain fields and secrets are two operations: stop at the first that is refused.
        if (!sameFields(s.fields, props.row.fields)) result = await updateConnectionAction({ type: type.name, name, fields: s.fields });
        if ((result === undefined || result.ok) && Object.keys(s.secrets).length > 0) result = await rotateConnectionAction({ type: type.name, name, secrets: s.secrets });
        if (result === undefined) {
          props.onClose();
          return;
        }
      }
      if (result?.ok) {
        reportOutcome(creating ? `Added ${ref}` : `Saved ${ref}`, result.value);
        if (creating && Object.hasOwn(TESTED_AT_ONCE, type.name) && (type.name !== "s3" || chosen.length > 0)) {
          // A bucket that does not work must not become a destination: every backup would then fail.
          if ((await sendTest(type.name, name)) && type.name === "s3" && sendsBackups) for (const s of props.servers.filter((x) => chosen.includes(x.id))) await sendBackups(s, ref);
        }
        props.onDone?.(ref);
        props.onClose();
        router.refresh();
      } else if (result) {
        setFailure(result.error);
        setErrors(messagesOfRefusal(result.issues));
      }
    } catch {
      setFailure("The request failed before the dashboard answered. Check the connection and try again.");
    } finally {
      setPending(false);
    }
  }

  const stored = props.mode === "edit" ? props.row.secretNames : [];
  const problems = submitted ? Object.keys(errors).length : 0;
  const ref = connectionRef(type.name, creating ? draft.name.trim() || "<name>" : props.mode === "edit" ? props.row.name : "");

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent size="lg">
        <form noValidate onSubmit={(e) => void save(e)} className="flex min-h-0 flex-1 flex-col">
          <DialogHeader
            title={creating ? "Add a connection" : `Edit ${ref}`}
            description={`${type.summary.charAt(0).toUpperCase()}${type.summary.slice(1)}. Secrets are stored encrypted and are never shown again; leave a secret empty to keep it.`}
          />
          <DialogBody className="grid gap-5">
            {failure !== null && (
              <Callout tone="danger" title="Not saved" actions={<StepUpAction error={failure} />}>
                {failure}
              </Callout>
            )}
            {problems > 0 && failure === null && (
              <Callout tone="danger" title="Not saved yet">
                {problems === 1 ? "One field needs attention." : `${problems} fields need attention.`}
              </Callout>
            )}

            {typeSelect}
            {githubFlow && (
              <Callout
                tone="info"
                title="You can connect GitHub in one click instead"
                actions={
                  <Button type="button" size="sm" onClick={() => setManual(false)}>
                    Connect with GitHub
                  </Button>
                }
              >
                Keelson creates the GitHub App for you, so there is nothing to paste.
              </Callout>
            )}

            {creating && (
              <TextField
                id={`${base}-name`}
                label="Name"
                hint={
                  <>
                    Written <span className="font-mono text-fg">{ref}</span> in files.
                  </>
                }
                error={visible("name")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="ops"
                autoComplete="off"
                mono
                autoFocus
              />
            )}

            <ConnectionFields key={type.name} type={type} draft={draft} onChange={setDraft} errors={submitted ? errors : {}} stored={stored} idBase={`${base}-f`} />

            {creating && type.scope === "agent" && props.servers.length > 0 && (
              <Field
                id={`${base}-servers`}
                label="Assign to servers"
                group
                optional
                hint="The connection is written into each server's file and its secrets are sent to that server, signed. You can assign it later."
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  {props.servers.map((s) => (
                    <CheckboxField
                      key={s.id}
                      id={`${base}-server-${s.id}`}
                      label={s.name}
                      hint={s.reachable ? undefined : "Does not answer now: it will show as out of date until you push again."}
                      checked={chosen.includes(s.id)}
                      onCheckedChange={(on) => setChosen(on === true ? [...chosen, s.id] : chosen.filter((id) => id !== s.id))}
                    />
                  ))}
                </div>
              </Field>
            )}
            {creating && type.name === "s3" && chosen.length > 0 && (
              <CheckboxField
                id={`${base}-backups`}
                label="Send their backups there"
                hint="Every backup that stays on the disk of these servers, and those of the databases you add later. A copy stays on the disk."
                checked={sendsBackups}
                onCheckedChange={(on) => setSendsBackups(on === true)}
              />
            )}
            {creating && type.scope === "dashboard" && <p className="text-xs text-muted">The dashboard uses this one itself: it is never sent to a server.</p>}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={() => props.onClose()}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={pending}>
              {pending ? "Saving…" : creating ? (TESTED_AT_ONCE[type.name] ?? "Add connection") : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
