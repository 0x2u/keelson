"use client";

import { PencilIcon, PlusIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { addDatabaseAction, addRedisAction, addServiceAction, saveServiceStageAction } from "@/app/project-config-actions";
import { toastSaved } from "@/components/config/saved-toast";
import { DurationField, NAME_HINT, NAME_PATTERN, ReorderButtons, moveItem, SaveProblems, StringListField } from "@/components/config/FormParts";
import { ScheduleField, timezoneError, TimezoneField } from "@/components/config/ScheduleFields";
import { useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTrigger } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { CheckboxField, ChoiceCards, Segmented, SelectField, TextField } from "@/components/ui/form";
import type { ConfigOutcome, Op } from "@/contract/types";
import {
  backupsDraft,
  backupsErrors,
  backupsOps,
  DEFAULT_BACKUP_SCHEDULE,
  jobDraft,
  jobErrors,
  newCode,
  SCRIPT_TIMEOUT,
  jobOps,
  newServiceDraft,
  newServiceErrors,
  newServiceValue,
  type BackupsDraft,
  type BackupTarget,
  type DatabaseEngine,
  type CodeBuilder,
  type JobDraft,
  type JobErrors,
  type NewKind,
  type NewServiceDraft,
} from "@/lib/service-edit-core";
import { patchedKeys, PRESETS, STEP_KINDS, type ServiceSource, type StepKind } from "@/lib/stage-edit-core";
import { BackupKeyField, backupKeyError } from "@/components/projects/BackupKeyField";
import { volumeDatabase } from "@/lib/volume-backup-core";

/** What a job's action may name in the project: its declared secrets, its databases, the variables of each service. */
export interface JobContext {
  /** The project names where its code comes from: a job can run it. */
  hasSource: boolean;
  secrets: string[];
  databases: string[];
  /** Service name → the variables it names (its env and its secrets), for a bearer taken from it. */
  variables: Record<string, string[]>;
  /** What a new Redis could be given to, and whether it takes the project to a network of its own; absent when the agent cannot. */
  redis?: { users: string[]; likely: string[]; joinsNetwork: boolean };
  /** What a new managed database could be given to, and whether the agent runs a MySQL. */
  managed: { users: string[]; likely: string[]; mysql: boolean };
}

const NONE = "none";
const BEARERS = [
  { value: NONE, label: "None" },
  { value: "secret", label: "A secret of the project" },
  { value: "service", label: "A variable of a service" },
];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].map((m) => ({ value: m, label: m }));

/** A pencil that opens a dialog; the dialog's content is mounted only while it is open, so it starts from the file each time. */
function EditDialog({ label, size = "lg", trigger, children }: { label: string; size?: "md" | "lg"; trigger?: ReactNode; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title="Edit">
            <PencilIcon />
          </Button>
        )}
      </DialogTrigger>
      <DialogContent size={size}>{open && children(() => setOpen(false))}</DialogContent>
    </Dialog>
  );
}

/** The footer and problems of a form saved into the project's file: what the save changes, then Save. */
function SaveFooter({ summary, disabled, onSave, pending, label = "Save" }: { summary: string; disabled: boolean; onSave: () => void; pending: boolean; label?: string }) {
  return (
    <DialogFooter className="justify-between">
      <p className="min-w-0 flex-1 truncate text-xs text-muted" title={summary}>
        {summary}
      </p>
      <Button type="button" variant="primary" disabled={disabled} loading={pending} onClick={onSave}>
        {label}
      </Button>
    </DialogFooter>
  );
}

/**
 * The edits of a form in words, relative to the service: "Set paused to true · Remove timezone". A list of mappings (the
 * destinations of a backup) is counted, not spelled out.
 */
function opsSummary(ops: readonly Op[]): string {
  if (ops.length === 0) return "No change yet.";
  return ops
    .map((o) => {
      const where = o.path.slice(2).join(".");
      const v = o.value;
      if (o.op === "delete") return `Remove ${where}`;
      const shown = Array.isArray(v) ? (v.every((x) => typeof x !== "object") ? v.join(", ") : `${v.length} entr${v.length === 1 ? "y" : "ies"}`) : typeof v === "object" && v !== null ? "{…}" : String(v);
      return `Set ${where} to ${shown}`;
    })
    .join(" · ");
}

/** The environment patches some keys the form writes: what is set here may not be what applies there. */
function PatchedWarning({ source, keys }: { source: ServiceSource; keys: readonly string[] }) {
  const patched = patchedKeys(source).filter((k) => keys.includes(k));
  if (patched.length === 0) return null;
  return (
    <Callout tone="warning" title={`${source.env} changes ${patched.join(", ")} for this service`}>
      The environment patches these keys in the file (environments.{source.env}.services.{source.service}): what is set here may not be what applies.
    </Callout>
  );
}

function saved(service: string, what: string, close: () => void) {
  return (o: ConfigOutcome) => {
    toastSaved(o, `${service}: ${what} saved`);
    close();
  };
}

// --- A volume nothing backs up ----------------------------------------------------------------------------------------------

interface VolumeBackupProps {
  serverId: string;
  project: string;
  baseHash: string;
  volume: string;
  /** The service added to the file. */
  name: string;
  /** The key and destinations the server's other backups use; without them the key is asked for. */
  target?: BackupTarget;
}

/** Said instead of VolumeBackupHint for a database server: copying the files it is writing would look like a backup and not be one. */
export function DatabaseServerBackupHint({ volume }: { volume: string }) {
  return (
    <Callout tone="muted" title={`The volume ${volume} is not backed up`}>
      It holds the files of a database server, which cannot be copied while it runs. Make it a database service of the project, PostgreSQL or MySQL, or dump it from a scheduled job.
    </Callout>
  );
}

/** Said on the page of a service whose volume nothing saves, with the one action that adds its backup to the project's file. */
export function VolumeBackupHint({ canDeploy, ...props }: VolumeBackupProps & { canDeploy: boolean }) {
  return (
    <Callout
      tone="muted"
      title={`The volume ${props.volume} is not backed up`}
      actions={
        canDeploy && (
          <EditDialog
            label={`Back up the volume ${props.volume}`}
            size="md"
            trigger={
              <Button type="button" size="sm">
                Back it up
              </Button>
            }
          >
            {(close) => <VolumeBackupDialog {...props} onDone={close} />}
          </EditDialog>
        )
      }
    >
      What it holds exists only on this server&apos;s disk.
    </Callout>
  );
}

function VolumeBackupDialog({ serverId, project, baseHash, volume, name, target, onDone }: VolumeBackupProps & { onDone: () => void }) {
  const id = useId();
  const save = useOpAction();
  const [key, setKey] = useState("");
  const [sent, setSent] = useState(false);
  const keyError = target ? undefined : backupKeyError(key);
  const submit = () => {
    setSent(true);
    if (keyError) return;
    save.run(
      () => addServiceAction(serverId, project, baseHash, name, volumeDatabase(volume, target ?? { recipients: [key], destinations: [] })),
      (o) => {
        toastSaved(o, `${name} added to ${project}`, "Back up now on its page makes the first one.");
        onDone();
      },
    );
  };
  return (
    <>
      <DialogHeader title={`Back up the volume ${volume}`} description={`Adds the database ${name} to ${project}'s file: the files of the volume, saved every night at 03:00 UTC.`} />
      <DialogBody className="space-y-4">
        {target ? (
          <p className="text-[13px] text-muted">Encrypted to the key and sent where this server&apos;s other backups go.</p>
        ) : (
          <BackupKeyField id={`${id}-key`} value={key} onChange={setKey} error={sent ? keyError : undefined} />
        )}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <SaveFooter summary={`Adds services.${name}`} disabled={false} onSave={submit} pending={save.pending} label="Add the backup" />
    </>
  );
}

// --- Jobs ------------------------------------------------------------------------------------------------------------------

const JOB_KEYS = ["schedule", "timezone", "timeout", "alert_after", "realert_after", "catch_up", "paused", "build", "run", "host", "http", "backup", "retry"];

/** The pencil of a job on the project's page: its schedule, its action, its limits and retries, saved into the file. */
export function JobEditButton({ serverId, project, baseHash, source, context }: { serverId: string; project: string; baseHash: string; source: ServiceSource; context: JobContext }) {
  return (
    <EditDialog label={`Edit the job ${source.service}`}>
      {(close) => <JobDialog serverId={serverId} project={project} baseHash={baseHash} source={source} context={context} onDone={close} />}
    </EditDialog>
  );
}

function JobDialog({ serverId, project, baseHash, source, context, onDone }: { serverId: string; project: string; baseHash: string; source: ServiceSource; context: JobContext; onDone: () => void }) {
  const save = useOpAction();
  const [initial] = useState(() => jobDraft(source.raw));
  const [d, setD] = useState(initial);
  const errors = jobErrors(d);
  const tz = d.timezone.trim() ? timezoneError(d.timezone.trim()) : undefined;
  const ops = jobOps(["services", source.service], source.raw, initial, d);
  const submit = () => save.run(() => saveServiceStageAction(serverId, project, baseHash, { service: source.service, env: source.env }, "job", ops), saved(source.service, "job", onDone));
  return (
    <>
      <DialogHeader title={`Job · ${source.service}`} description={`What ${project}'s file says for this job, in every environment that runs it. An empty field takes the default.`} />
      <DialogBody className="space-y-5">
        <PatchedWarning source={source} keys={JOB_KEYS} />
        <JobFields draft={d} onChange={setD} errors={errors} timezoneProblem={tz} context={context} />
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <SaveFooter summary={opsSummary(ops)} disabled={ops.length === 0 || Object.keys(errors).length > 0 || tz !== undefined} onSave={submit} pending={save.pending} />
    </>
  );
}

/** What a job does, the project's own code among it. */
const DOES: { value: string; label: string }[] = [{ value: "code", label: "Run the project's code" }, ...STEP_KINDS];
const CODE_BUILDERS: { value: CodeBuilder; label: string }[] = [
  { value: "python", label: "Python" },
  { value: "node", label: "Node.js" },
  { value: "go", label: "Go" },
  { value: "php", label: "PHP" },
  { value: "dockerfile", label: "Its Dockerfile" },
];
const COMMANDS: Record<CodeBuilder, string> = { python: "python main.py", node: "node index.js", go: "", php: "php main.php", dockerfile: "" };

/** The fields of a job: when it runs, what it does, its limits and its retries. Shared by the job's pencil and a new job. */
function JobFields({ draft: d, onChange, errors, timezoneProblem, context }: { draft: JobDraft; onChange: (d: JobDraft) => void; errors: JobErrors; timezoneProblem: string | undefined; context: JobContext }) {
  const id = useId();
  const a = d.action;
  const code = d.code;
  const setAction = (next: Partial<JobDraft["action"]>) => onChange({ ...d, action: { ...a, ...next } });
  const services = Object.keys(context.variables);
  return (
    <div className="space-y-5">
      <fieldset className="space-y-4">
        <legend className="mb-2 text-[13px] font-medium text-fg">When it runs</legend>
        <CheckboxField
          id={`${id}-scheduled`}
          label="On a schedule"
          hint="Without one, the job runs only when someone starts it."
          checked={d.schedule !== ""}
          onCheckedChange={(v) => onChange({ ...d, schedule: v === true ? DEFAULT_BACKUP_SCHEDULE : "" })}
        />
        {d.schedule !== "" && (
          <div className="space-y-4 pl-7">
            <ScheduleField id={`${id}-schedule`} value={d.schedule} onChange={(schedule) => onChange({ ...d, schedule })} onBlur={() => undefined} error={errors.schedule} />
            <div className="grid gap-4 sm:grid-cols-2">
              <TimezoneField id={`${id}-tz`} value={d.timezone} onChange={(timezone) => onChange({ ...d, timezone })} onBlur={() => undefined} error={timezoneProblem} />
              <TextField id={`${id}-alert`} label="Alert after" hint="Failed runs in a row before an alert. Default 1." value={d.alertAfter} onChange={(e) => onChange({ ...d, alertAfter: e.target.value })} error={errors.alertAfter} inputMode="numeric" placeholder="1" />
            </div>
            <CheckboxField id={`${id}-paused`} label="Paused" hint="It keeps its schedule but does not run until resumed." checked={d.paused} onCheckedChange={(v) => onChange({ ...d, paused: v === true })} />
          </div>
        )}
      </fieldset>
      <fieldset className="space-y-4">
        <legend className="mb-2 text-[13px] font-medium text-fg">What it does</legend>
        <SelectField
          id={`${id}-kind`}
          label="Does"
          hint={code ? "Built from the repository when the job is deployed. Each run starts the latest build." : undefined}
          value={code ? "code" : a.kind}
          onValueChange={(v) => onChange(v === "code" ? { ...d, code: code ?? newCode(), timeout: d.timeout || SCRIPT_TIMEOUT } : { ...d, code: null, action: { ...a, kind: v as StepKind } })}
          options={DOES}
        />
        {code && (
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField
              id={`${id}-builder`}
              label="Written in"
              value={code.builder}
              // A command that was typed is kept; the one of a language goes with it.
              onValueChange={(v) => onChange({ ...d, code: { ...code, builder: v as CodeBuilder, dockerfile: code.dockerfile || "Dockerfile", command: code.command === COMMANDS[code.builder] ? COMMANDS[v as CodeBuilder] : code.command } })}
              options={CODE_BUILDERS}
            />
            {code.builder === "dockerfile" && <TextField id={`${id}-dockerfile`} label="Dockerfile" hint="Its path in the repository." value={code.dockerfile} onChange={(e) => onChange({ ...d, code: { ...code, dockerfile: e.target.value } })} error={errors.dockerfile} mono />}
            <TextField id={`${id}-start`} label="Command" hint={code.builder === "go" || code.builder === "dockerfile" ? "Empty: the image's own." : undefined} placeholder={COMMANDS[code.builder] || undefined} value={code.command} onChange={(e) => onChange({ ...d, code: { ...code, command: e.target.value } })} optional mono />
          </div>
        )}
        {!code && a.kind === "run" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id={`${id}-image`} label="Image" placeholder="alpine:3" value={a.image} onChange={(e) => setAction({ image: e.target.value })} error={errors.image} mono />
            <TextField id={`${id}-command`} label="Command" placeholder="sh -c 'echo hello'" value={a.command} onChange={(e) => setAction({ command: e.target.value })} mono />
          </div>
        )}
        {!code && a.kind === "host" && <TextField id={`${id}-host`} label="Command on the server" hint="Needs host steps allowed in the server's file." value={a.command} onChange={(e) => setAction({ command: e.target.value })} error={errors.command} mono />}
        {!code && a.kind === "backup" && (
          <SelectField
            id={`${id}-database`}
            label="Database"
            value={a.database || undefined}
            onValueChange={(database) => setAction({ database })}
            options={context.databases.map((db) => ({ value: db, label: db }))}
            placeholder={context.databases.length === 0 ? "The project has no database service" : "Choose…"}
            error={errors.database}
          />
        )}
        {!code && a.kind === "http" && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
              <SelectField id={`${id}-method`} label="Method" value={a.method || "GET"} onValueChange={(method) => setAction({ method })} options={METHODS} />
              <TextField id={`${id}-url`} label="Address" placeholder="https://shop.example/api/cron/report" value={a.url} onChange={(e) => setAction({ url: e.target.value })} error={errors.url} mono />
            </div>
            <SelectField id={`${id}-bearer`} label="Authorization token" hint="Sent as Authorization: Bearer …" value={d.bearer || NONE} onValueChange={(v) => onChange({ ...d, bearer: v === NONE ? "" : (v as JobDraft["bearer"]) })} options={BEARERS} error={d.bearer === "" ? undefined : errors.bearer} />
            {d.bearer === "secret" && (
              <SelectField
                id={`${id}-secret`}
                label="Secret"
                value={d.bearerSecret || undefined}
                onValueChange={(bearerSecret) => onChange({ ...d, bearerSecret })}
                options={context.secrets.map((s) => ({ value: s, label: s }))}
                placeholder={context.secrets.length === 0 ? "The project declares no secret" : "Choose…"}
              />
            )}
            {d.bearer === "service" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <SelectField id={`${id}-from`} label="Service" value={d.bearerService || undefined} onValueChange={(bearerService) => onChange({ ...d, bearerService })} options={services.map((s) => ({ value: s, label: s }))} />
                <TextField id={`${id}-env`} label="Its variable" placeholder="CRON_SECRET" value={d.bearerEnv} onChange={(e) => onChange({ ...d, bearerEnv: e.target.value })} list={`${id}-vars`} autoComplete="off" mono />
                <datalist id={`${id}-vars`}>
                  {(context.variables[d.bearerService] ?? []).map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              </div>
            )}
          </div>
        )}
      </fieldset>
      <fieldset className="grid gap-4 sm:grid-cols-3">
        <legend className="mb-2 text-[13px] font-medium text-fg">Limits and retries</legend>
        <DurationField id={`${id}-timeout`} label="Time limit" help="Between 1s and 1h." value={d.timeout} onChange={(timeout) => onChange({ ...d, timeout })} error={errors.timeout} placeholder="10m" />
        <TextField id={`${id}-attempts`} label="Attempts" hint="Runs a failed job again, up to 10 times." value={d.attempts} onChange={(e) => onChange({ ...d, attempts: e.target.value })} error={errors.attempts} inputMode="numeric" placeholder="1" />
        <DurationField id={`${id}-backoff`} label="Between attempts" value={d.backoff} onChange={(backoff) => onChange({ ...d, backoff })} error={errors.backoff} placeholder="30s" />
      </fieldset>
    </div>
  );
}

// --- Backups ---------------------------------------------------------------------------------------------------------------

/** The pencil of a database's backups on the project's page: when, how many are kept, who can read them, where they go. */
export function BackupsEditButton({ serverId, project, baseHash, source, connections }: { serverId: string; project: string; baseHash: string; source: ServiceSource; connections: string[] }) {
  return (
    <EditDialog label={`Edit the backups of ${source.service}`}>
      {(close) => <BackupsDialog serverId={serverId} project={project} baseHash={baseHash} source={source} connections={connections} onDone={close} />}
    </EditDialog>
  );
}

function BackupsDialog({ serverId, project, baseHash, source, connections, onDone }: { serverId: string; project: string; baseHash: string; source: ServiceSource; connections: string[]; onDone: () => void }) {
  const id = useId();
  const save = useOpAction();
  const [initial] = useState(() => backupsDraft(source.raw));
  const [d, setD] = useState(initial);
  const [added, setAdded] = useState(0);
  const errors = backupsErrors(d);
  const tz = d.enabled && d.timezone.trim() ? timezoneError(d.timezone.trim()) : undefined;
  const ops = backupsOps(["services", source.service], source.raw, initial, d);
  const setDest = (i: number, next: Partial<BackupsDraft["destinations"][number]>) => setD({ ...d, destinations: d.destinations.map((x, j) => (j === i ? { ...x, ...next } : x)) });
  const submit = () => save.run(() => saveServiceStageAction(serverId, project, baseHash, { service: source.service, env: source.env }, "backups", ops), saved(source.service, "backups", onDone));
  return (
    <>
      <DialogHeader title={`Backups · ${source.service}`} description={`What ${project}'s file says for the backups of this database. An empty field takes the default.`} />
      <DialogBody className="space-y-5">
        <PatchedWarning source={source} keys={["backups"]} />
        <CheckboxField id={`${id}-on`} label="Back it up on a schedule" hint={initial.enabled ? "Unchecked, the whole backups block leaves the file; the backups already made stay where they are." : "Copies of the database, made by the agent."} checked={d.enabled} onCheckedChange={(v) => setD({ ...d, enabled: v === true })} />
        {d.enabled && (
          <>
            <ScheduleField id={`${id}-schedule`} value={d.schedule} onChange={(schedule) => setD({ ...d, schedule })} onBlur={() => undefined} error={errors.schedule} />
            <div className="grid gap-4 sm:grid-cols-3">
              <TimezoneField id={`${id}-tz`} value={d.timezone} onChange={(timezone) => setD({ ...d, timezone })} onBlur={() => undefined} error={tz} />
              <TextField id={`${id}-keep`} label="Keep the newest" hint="Default 14." value={d.keep} onChange={(e) => setD({ ...d, keep: e.target.value })} error={errors.keep} inputMode="numeric" placeholder="14" />
              <TextField id={`${id}-days`} label="Nothing older than (days)" hint="Empty: no age limit." value={d.keepDays} onChange={(e) => setD({ ...d, keepDays: e.target.value })} error={errors.keepDays} inputMode="numeric" placeholder="30" />
            </div>
            <CheckboxField id={`${id}-paused`} label="Paused" hint="No scheduled backup until resumed; Back up now still works." checked={d.paused} onCheckedChange={(v) => setD({ ...d, paused: v === true })} />
            <StringListField
              id={`${id}-recipients`}
              label="Encrypt to"
              help="age public keys (age1…): each backup is encrypted so that only the matching secret keys can read it. With none here, the key of the server is used (its Settings tab); with none there either, every backup fails."
              values={d.recipients}
              onChange={(recipients) => setD({ ...d, recipients })}
              error={errors.recipients}
              placeholder="age1…"
              addLabel="Paste a key"
            />
            <fieldset className="space-y-3">
              <legend className="mb-2 text-[13px] font-medium text-fg">Where they go</legend>
              {d.destinations.length === 0 && <p className="text-xs text-muted">Nowhere named: the agent&apos;s default directory on this server.</p>}
              {d.destinations.map((x, i) => (
                <div key={x.id} className="space-y-3 rounded-lg bg-sunken/60 p-3 shadow-[inset_0_0_0_1px_var(--line)]">
                  <div className="flex items-center justify-between gap-2">
                    <Segmented
                      label={`Destination ${i + 1}`}
                      value={x.kind}
                      onChange={(kind) => setDest(i, { kind })}
                      options={[
                        { value: "local", label: "This server" },
                        { value: "connection", label: "S3 connection" },
                      ]}
                    />
                    <ReorderButtons noun={`destination ${i + 1}`} index={i} count={d.destinations.length} onMove={(delta) => setD({ ...d, destinations: moveItem(d.destinations, i, delta) })} onRemove={() => setD({ ...d, destinations: d.destinations.filter((_, j) => j !== i) })} />
                  </div>
                  {x.kind === "local" ? (
                    <TextField id={`${id}-${x.id}-local`} label="Directory" placeholder="/var/backups/keelson" value={x.local} onChange={(e) => setDest(i, { local: e.target.value })} error={errors.destinations?.[x.id]} mono />
                  ) : (
                    <SelectField
                      id={`${id}-${x.id}-conn`}
                      label="Connection"
                      value={x.connection || undefined}
                      onValueChange={(connection) => setDest(i, { connection })}
                      options={[...new Set([...connections, ...(x.connection ? [x.connection] : [])])].map((c) => ({ value: c, label: c }))}
                      placeholder={connections.length === 0 ? "This server has no s3 connection" : "Choose…"}
                      error={errors.destinations?.[x.id]}
                    />
                  )}
                </div>
              ))}
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setAdded(added + 1);
                  setD({ ...d, destinations: [...d.destinations, { id: `new-${added}`, kind: "local", local: "", connection: "" }] });
                }}
              >
                <PlusIcon />
                Add a destination
              </Button>
            </fieldset>
          </>
        )}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <SaveFooter summary={opsSummary(ops)} disabled={ops.length === 0 || Object.keys(errors).length > 0 || tz !== undefined} onSave={submit} pending={save.pending} />
    </>
  );
}

// --- A new service ---------------------------------------------------------------------------------------------------------

const KINDS: { value: NewKind | "redis"; title: string; description: string }[] = [
  { value: "image", title: "Container from an image", description: "Runs an image of a registry, such as ghcr.io/acme/web." },
  { value: "build", title: "Container built here", description: "Built from the project's repository, with its Dockerfile or a preset." },
  { value: "static", title: "Static site", description: "Files of the project served by the proxy." },
  { value: "job", title: "Job", description: "A script of the project, a command or a request: on a schedule or on demand." },
  { value: "database", title: "Database", description: "PostgreSQL, MySQL or SQLite, with nightly backups." },
  { value: "redis", title: "Redis", description: "A cache or a queue that only this project reaches. Nothing to set." },
];
const ENGINES: { value: DatabaseEngine; label: string }[] = [
  { value: "postgres-managed", label: "PostgreSQL on the platform" },
  { value: "mysql-managed", label: "MySQL on the platform" },
  { value: "postgres-external", label: "PostgreSQL on another server" },
  { value: "sqlite", label: "SQLite file" },
];

/**
 * The New service button of a project's page: a dialog that writes one new service in the project's file, from the few
 * fields its kind needs. The rest (routes, triggers, roll out) is set afterwards in the forms of its pipeline.
 */
export function NewServiceButton({ serverId, project, baseHash, existing, environments, context, backupTarget }: { serverId: string; project: string; baseHash: string; existing: string[]; environments: string[]; context: JobContext; backupTarget?: BackupTarget }) {
  return (
    <EditDialog
      label="New service"
      trigger={
        <Button type="button" size="sm">
          <PlusIcon />
          New service
        </Button>
      }
    >
      {(close) => <NewServiceDialog serverId={serverId} project={project} baseHash={baseHash} existing={existing} environments={environments} context={context} backupTarget={backupTarget} onDone={close} />}
    </EditDialog>
  );
}

/** Which services receive the address of the one that is added. */
function AddressUsers({ id, variable, all, chosen, onChange }: { id: string; variable: string; all: string[]; chosen: string[]; onChange: (users: string[]) => void }) {
  if (all.length === 0) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-[13px] font-medium text-fg">Give its address, as {variable}, to</legend>
      {all.map((u) => (
        <CheckboxField key={u} id={`${id}-${u}`} label={u} checked={chosen.includes(u)} onCheckedChange={(on) => onChange(on === true ? [...chosen, u] : chosen.filter((x) => x !== u))} />
      ))}
    </fieldset>
  );
}

function NewServiceDialog({ serverId, project, baseHash, existing, environments, context, backupTarget, onDone }: { serverId: string; project: string; baseHash: string; existing: string[]; environments: string[]; context: JobContext; backupTarget?: BackupTarget; onDone: () => void }) {
  const id = useId();
  const save = useOpAction();
  const [name, setName] = useState("");
  const [d, setD] = useState<NewServiceDraft>(() => newServiceDraft(context.hasSource));
  const [redis, setRedis] = useState(false);
  const [users, setUsers] = useState<string[]>(context.redis?.likely ?? []);
  const [readers, setReaders] = useState<string[]>(context.managed.likely);
  const managed = !redis && d.kind === "database" && (d.engine === "postgres-managed" || d.engine === "mysql-managed");
  const [key, setKey] = useState("");
  const [sent, setSent] = useState(false);
  const nameError = !NAME_PATTERN.test(name) ? NAME_HINT : existing.includes(name) ? `${project} already has a service named ${name}.` : undefined;
  const errors = redis ? {} : newServiceErrors(d);
  const tz = !redis && d.kind === "job" && d.job.timezone.trim() ? timezoneError(d.job.timezone.trim()) : undefined;
  // The key is asked for only when the server has none to give.
  const askKey = !redis && d.kind === "database" && d.nightly && !backupTarget;
  const keyError = askKey ? backupKeyError(key) : undefined;
  const invalid = nameError !== undefined || Object.keys(errors).length > 0 || tz !== undefined || keyError !== undefined;
  const show = (e: string | undefined) => (sent ? e : undefined);
  const submit = () => {
    setSent(true);
    if (invalid) return;
    if (redis) {
      save.run(
        () => addRedisAction(serverId, project, baseHash, name, users, backupTarget),
        (o) => {
          toastSaved(o, `${name} added to ${project}`, users.length > 0 ? `It is starting. Deploy ${users.join(", ")} again to receive REDIS_URL.` : "It is starting.");
          onDone();
        },
      );
      return;
    }
    if (managed) {
      save.run(
        () => addDatabaseAction(serverId, project, baseHash, name, newServiceValue(d, backupTarget ?? { recipients: [key], destinations: [] }), readers),
        (o) => {
          toastSaved(o, `${name} added to ${project}`, readers.length > 0 ? `It is being created. Deploy ${readers.join(", ")} again to receive DATABASE_URL.` : "It is being created.");
          onDone();
        },
      );
      return;
    }
    save.run(
      () => addServiceAction(serverId, project, baseHash, name, newServiceValue(d, backupTarget ?? { recipients: [key], destinations: [] })),
      (o) => {
        toastSaved(o, `${name} added to ${project}`, "Deploy it from its pipeline once it is set up.");
        onDone();
      },
    );
  };
  return (
    <>
      <DialogHeader title="New service" description={`Adds a service to ${project}'s file. Routes, triggers and the roll out are set afterwards, in its pipeline.`} />
      <DialogBody className="space-y-5">
        <TextField id={`${id}-name`} label="Name" hint={NAME_HINT} value={name} onChange={(e) => setName(e.target.value.trim())} error={name === "" ? show(nameError) : nameError} placeholder="web" autoComplete="off" required mono />
        <ChoiceCards
          label="Kind"
          value={redis ? "redis" : d.kind}
          onChange={(kind) => {
            setRedis(kind === "redis");
            if (kind !== "redis") setD({ ...d, kind });
            else if (name === "") setName(["redis", "cache", "queue"].find((n) => !existing.includes(n)) ?? "");
          }}
          options={KINDS.filter((k) => k.value !== "redis" || context.redis !== undefined)}
          columns={3}
        />
        {redis && context.redis && (
          <div className="space-y-3">
            <AddressUsers id={`${id}-redis`} variable="REDIS_URL" all={context.redis.users} chosen={users} onChange={setUsers} />
            <p className="text-xs text-muted">
              It starts at once and keeps its data in a volume{backupTarget ? ", backed up every night" : ""}. The services you tick read its address when you deploy them again.
              {context.redis.joinsNetwork && " The project gets a network of its own (network: private), which each service joins at its next deployment: until then, it does not reach the Redis."}
            </p>
          </div>
        )}
        {!redis && (d.kind === "image" || d.kind === "build") && (
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            {d.kind === "image" ? (
              <TextField id={`${id}-image`} label="Image" hint="The repository; a deployment picks the tag." placeholder="ghcr.io/acme/web" value={d.image} onChange={(e) => setD({ ...d, image: e.target.value })} error={d.image ? errors.image : show(errors.image)} required mono />
            ) : (
              <div className="space-y-3">
                <Segmented
                  label="Built with"
                  value={d.builder}
                  onChange={(builder) => setD({ ...d, builder })}
                  options={[
                    { value: "dockerfile", label: "Its Dockerfile" },
                    { value: "preset", label: "A preset" },
                  ]}
                />
                {d.builder === "dockerfile" ? (
                  <TextField id={`${id}-dockerfile`} label="Dockerfile" hint="Its path in the repository." value={d.dockerfile} onChange={(e) => setD({ ...d, dockerfile: e.target.value })} error={errors.dockerfile} mono />
                ) : (
                  <SelectField id={`${id}-preset`} label="Preset" hint="Writes the Dockerfile for the framework." value={d.preset} onValueChange={(preset) => setD({ ...d, preset })} options={PRESETS.filter(Boolean).map((p) => ({ value: p, label: p }))} />
                )}
              </div>
            )}
            <TextField id={`${id}-port`} label="Port" hint="Needed behind a route." placeholder="3000" value={d.port} onChange={(e) => setD({ ...d, port: e.target.value })} error={errors.port} inputMode="numeric" optional />
          </div>
        )}
        {!redis && d.kind === "static" && <StringListField id={`${id}-from`} label="Files" help="Globs relative to the build, such as dist/**." values={d.from} onChange={(from) => setD({ ...d, from })} error={errors.from} placeholder="dist/**" addLabel="Add a glob" required />}
        {!redis && d.kind === "job" && <JobFields draft={d.job} onChange={(job) => setD({ ...d, job })} errors={sent ? (errors.job ?? {}) : {}} timezoneProblem={tz} context={context} />}
        {!redis && d.kind === "database" && (
          <div className="space-y-4">
            <SelectField id={`${id}-engine`} label="Engine" value={d.engine} onValueChange={(engine) => setD({ ...d, engine: engine as DatabaseEngine })} options={ENGINES.filter((e) => e.value !== "mysql-managed" || context.managed.mysql)} />
            {managed && <AddressUsers id={`${id}-managed`} variable="DATABASE_URL" all={context.managed.users} chosen={readers} onChange={setReaders} />}
            {d.engine === "postgres-external" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField id={`${id}-host`} label="Host" value={d.host} onChange={(e) => setD({ ...d, host: e.target.value })} error={show(errors.host)} required mono />
                <TextField id={`${id}-dbport`} label="Port" placeholder="5432" value={d.dbPort} onChange={(e) => setD({ ...d, dbPort: e.target.value })} error={errors.dbPort} inputMode="numeric" optional />
                <TextField id={`${id}-db`} label="Database" value={d.database} onChange={(e) => setD({ ...d, database: e.target.value })} error={show(errors.database)} required mono />
                <TextField id={`${id}-user`} label="User" hint="Its password is a secret of a postgres connection." value={d.user} onChange={(e) => setD({ ...d, user: e.target.value })} error={show(errors.user)} required mono />
              </div>
            )}
            {d.engine === "sqlite" && <TextField id={`${id}-path`} label="File" hint="The absolute path of the database file on the server." placeholder="/srv/app/data/app.db" value={d.path} onChange={(e) => setD({ ...d, path: e.target.value })} error={show(errors.path)} required mono />}
            <CheckboxField id={`${id}-nightly`} label="Back it up every night at 03:00 UTC" hint={backupTarget ? "With the key and destinations of this server's other backups. They can be edited afterwards on this page." : "They can be edited afterwards on this page."} checked={d.nightly} onCheckedChange={(v) => setD({ ...d, nightly: v === true })} />
            {askKey && <BackupKeyField id={`${id}-key`} value={key} onChange={setKey} error={key ? keyError : show(keyError)} />}
          </div>
        )}
        {environments.length > 1 && (
          <p className="text-xs text-muted">
            It goes in every environment of the project ({environments.join(", ")}); a pull-request preview takes containers and static sites only. An environment changes it under environments.&lt;env&gt;.services in the file.
          </p>
        )}
        <SaveProblems issues={save.failure?.issues ?? []} message={save.error ?? undefined} />
      </DialogBody>
      <SaveFooter summary={name ? `Adds services.${name}` : "Name the service."} disabled={sent && invalid} onSave={submit} pending={save.pending} label="Add the service" />
    </>
  );
}
