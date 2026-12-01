"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { setThresholdsAction } from "@/app/notifications-actions";
import { SwitchField, TextField } from "@/components/forms/fields";
import { EventsField } from "@/components/notifications/EventsField";
import { Notice } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import {
  CERT_DAYS_RANGE,
  DEFAULT_CERT_WARN_DAYS,
  DEFAULT_COOLDOWN,
  DEFAULT_DISK_PERCENT,
  DEFAULT_EVENTS,
  DEFAULT_MEMORY_PERCENT,
  parseRules,
  PERCENT_RANGE,
  rulesDraft,
  type NotificationsBlock,
  type RulesDraft,
} from "@/lib/notifications-core";

/** The server's alert rules: which events it sends and when a host alert is raised. An empty field is the agent's default. */
export function RulesDialog({ serverId, serverName, hash, block, onClose }: { serverId: string; serverName: string; hash: string; block: NotificationsBlock; onClose: () => void }) {
  const base = useId();
  const { pending, error, run } = useOpAction();
  const [custom, setCustom] = useState(block.events !== null);
  const [events, setEvents] = useState<string[]>([...(block.events ?? DEFAULT_EVENTS)]);
  const [draft, setDraft] = useState<RulesDraft>(() => rulesDraft(block));
  const [submitted, setSubmitted] = useState(false);
  const parsed = parseRules(draft);
  const errors = parsed.ok ? {} : parsed.errors;
  const shown = (field: keyof RulesDraft) => (submitted ? errors[field] : undefined);
  const set = (key: keyof RulesDraft) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  function save() {
    setSubmitted(true);
    if (!parsed.ok) return;
    run(
      () => setThresholdsAction({ serverId, events: custom ? events : null, ...parsed.value, baseHash: hash }),
      (o) => {
        toast.success(o.unchanged ? "Nothing to change" : "Saved the alert rules");
        onClose();
      },
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Alert rules of {serverName}</DialogTitle>
          <DialogDescription>Which events this server sends to its channels, and when it raises a host alert. A project can replace the events with its own.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-5">
          {error !== null && (
            <Notice title="Not saved" action={<StepUpAction error={error} />}>
              {error}
            </Notice>
          )}
          <SwitchField id={`${base}-custom`} label="Choose the events" help={custom ? undefined : `Off: the agent's default events (${DEFAULT_EVENTS.length}): what needs attention, without every routine success.`} checked={custom} onChange={setCustom} />
          {custom && <EventsField id={`${base}-events`} label="Events" help="An empty choice sends nothing." selected={events} onChange={setEvents} />}
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField
              id={`${base}-disk`}
              label="Disk full at (%)"
              optional
              help={`Default ${DEFAULT_DISK_PERCENT}. Between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`}
              error={shown("diskPercent")}
              value={draft.diskPercent}
              onChange={set("diskPercent")}
              placeholder={String(DEFAULT_DISK_PERCENT)}
              inputMode="numeric"
              mono
            />
            <TextField
              id={`${base}-memory`}
              label="Memory low at (% in use)"
              optional
              help={`Default ${DEFAULT_MEMORY_PERCENT}. Between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`}
              error={shown("memoryPercent")}
              value={draft.memoryPercent}
              onChange={set("memoryPercent")}
              placeholder={String(DEFAULT_MEMORY_PERCENT)}
              inputMode="numeric"
              mono
            />
            <TextField
              id={`${base}-cert`}
              label="Warn about a certificate (days before)"
              optional
              help={`Default ${DEFAULT_CERT_WARN_DAYS}. Between ${CERT_DAYS_RANGE.min} and ${CERT_DAYS_RANGE.max}.`}
              error={shown("certWarnDays")}
              value={draft.certWarnDays}
              onChange={set("certWarnDays")}
              placeholder={String(DEFAULT_CERT_WARN_DAYS)}
              inputMode="numeric"
              mono
            />
            <TextField
              id={`${base}-cooldown`}
              label="Alert cooldown"
              optional
              help={`Default ${DEFAULT_COOLDOWN}. The same alert is not repeated within it. A number and a unit, for example 90s, 5m or 1h30m.`}
              error={shown("cooldown")}
              value={draft.cooldown}
              onChange={set("cooldown")}
              placeholder={DEFAULT_COOLDOWN}
              mono
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" loading={pending} onClick={save}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
