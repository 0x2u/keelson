"use client";

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { cancelRestartAction, planRestartAction, restartProgressAction } from "@/app/server-restart-actions";
import { ConfirmDialog, GatedButton, toastActionError, useOpAction } from "@/components/kit/actions";
import { WithCode } from "@/components/kit/inline-code";
import { StatusBadge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CheckboxField, Segmented, TextField } from "@/components/ui/form";
import { RelativeTime } from "@/components/ui/time";
import type { ServerRestart } from "@/contract/types";
import { followRestart, nextNight, parsePlanned, RESTART_POLL_MS, restartUnderWay, restartView, toLocalInput } from "@/lib/server-restart-core";

interface Target {
  id: string;
  name: string;
  canDeploy: boolean;
}

/** Follows a restart from `initial` on: `quiet` is true while the agent does not answer, which a machine that restarts does not. */
function useRestart(serverId: string, initial: ServerRestart) {
  const [restart, setRestart] = useState(initial);
  const [quiet, setQuiet] = useState(false);
  // The page was rendered again (after an action, or by itself): what it read is newer.
  const [rendered, setRendered] = useState(initial);
  if (rendered !== initial) {
    setRendered(initial);
    setRestart(initial);
  }
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      if (followRestart(restart, Date.now())) {
        // The dashboard itself may be on the machine that restarts: the call then fails, which is no answer either.
        const next = await restartProgressAction(serverId).catch(() => null);
        if (stopped) return;
        setQuiet(next === null);
        if (next !== null) return setRestart(next); // starts the next look
      }
      timer = setTimeout(() => void look(), RESTART_POLL_MS);
    };
    timer = setTimeout(() => void look(), RESTART_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [restart, serverId]);
  return { restart, setRestart, quiet };
}

const never = () => () => {};

/** The date and the time where the reader is. The server does not know them: nothing is shown until the browser does. */
function LocalTime({ at }: { at: string }) {
  const text = useSyncExternalStore(
    never,
    () => new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(new Date(at)),
    () => "",
  );
  return <time dateTime={at}>{text}</time>;
}

export function ServerRestartCard({ server, initial, needed }: { server: Target; initial: ServerRestart; needed: boolean }) {
  const { restart, setRestart, quiet } = useRestart(server.id, initial);
  const cancel = useOpAction();
  const view = restartView(restart);
  const planned = restart.state === "scheduled";
  const underWay = restartUnderWay(restart);

  return (
    <Card>
      <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div className="min-w-0 space-y-1 text-[13px]" aria-live="polite">
          {view && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <StatusBadge view={view} />
              {planned && restart.at && (
                <span className="font-medium text-fg">
                  <LocalTime at={restart.at} />
                </span>
              )}
              {!planned && !underWay && restart.finished_at && <RelativeTime at={restart.finished_at} className="text-faint" />}
            </div>
          )}
          <p className="text-muted [overflow-wrap:anywhere]">
            {!restart.available ? (
              <WithCode text="This server needs one command first, on the server: `sudo keelson-agent install --upgrade`." />
            ) : quiet ? (
              "The server does not answer. This is normal while it restarts."
            ) : planned ? (
              restart.skip_backups ? "The databases are not backed up first." : "The databases are backed up first."
            ) : restart.message ? (
              restart.message
            ) : needed ? (
              "An update is waiting for a restart of this server."
            ) : (
              "No restart is planned."
            )}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {(planned || restart.state === "preparing") && (
            <GatedButton
              canDeploy={server.canDeploy}
              loading={cancel.pending}
              onClick={() =>
                cancel.run(
                  async () => {
                    const r = await cancelRestartAction(server.id);
                    if (!r.ok) toastActionError("The restart was not cancelled", r.error);
                    return r;
                  },
                  (r) => {
                    setRestart(r);
                    toast.success("Restart cancelled");
                  },
                )
              }
            >
              Cancel restart
            </GatedButton>
          )}
          {!underWay && restart.available && <PlanRestart server={server} planned={planned ? restart : null} primary={needed && !planned} onPlanned={setRestart} />}
        </div>
      </div>
    </Card>
  );
}

function PlanRestart({ server, planned, primary, onPlanned }: { server: Target; planned: ServerRestart | null; primary: boolean; onPlanned: (r: ServerRestart) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<"later" | "now">("later");
  const [time, setTime] = useState("");
  const [backups, setBackups] = useState(true);
  const [invalid, setInvalid] = useState<string>();
  const { pending, error, run, clear } = useOpAction();

  const show = (next: boolean) => {
    if (next) {
      clear();
      setInvalid(undefined);
      setWhen("later");
      setTime(toLocalInput(planned?.at ? new Date(planned.at) : nextNight(new Date())));
      setBackups(!planned?.skip_backups);
    }
    setOpen(next);
  };
  const confirm = () => {
    const parsed = when === "now" ? { at: null } : parsePlanned(time, new Date());
    if ("error" in parsed) return setInvalid(parsed.error);
    run(
      () => planRestartAction(server.id, { at: parsed.at, skipBackups: !backups }),
      (r) => {
        onPlanned(r);
        setOpen(false);
        toast.success(parsed.at === null ? "The restart begins" : "Restart planned");
      },
    );
  };

  return (
    <>
      <GatedButton canDeploy={server.canDeploy} stepUp variant={primary ? "primary" : "secondary"} onClick={() => show(true)}>
        {planned ? "Change" : "Plan a restart"}
      </GatedButton>
      <ConfirmDialog
        open={open}
        onOpenChange={show}
        title={`Restart ${server.name}`}
        description="Everything on this server stops for a minute or two, then starts again by itself."
        confirmLabel={when === "now" ? "Restart now" : "Plan restart"}
        destructive={when === "now"}
        typeToConfirm={when === "now" ? server.name : undefined}
        pending={pending}
        error={error}
        onConfirm={confirm}
      >
        <Segmented
          label="When"
          value={when}
          onChange={setWhen}
          options={[
            { value: "later", label: "At a time" },
            { value: "now", label: "Now" },
          ]}
        />
        {when === "later" && (
          <TextField
            id={`${id}-time`}
            type="datetime-local"
            label="Date and time"
            hint={`Your time (${Intl.DateTimeFormat().resolvedOptions().timeZone}). Work under way can delay it by an hour at most.`}
            value={time}
            onChange={(e) => {
              setTime(e.target.value);
              setInvalid(undefined);
            }}
            error={invalid}
            disabled={pending}
          />
        )}
        <CheckboxField id={`${id}-backups`} label="Back up the databases first" hint="If a backup fails, the server is not restarted." checked={backups} onCheckedChange={(v) => setBackups(v === true)} disabled={pending} />
      </ConfirmDialog>
    </>
  );
}
