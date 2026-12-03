"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { setThresholdsAction } from "@/app/notifications-actions";
import { EventsField } from "@/components/notifications/EventsField";
import { StepUpAction, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { SwitchField, TextField } from "@/components/ui/form";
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

  const threshold = (key: keyof RulesDraft, label: string, hint: string, placeholder: string, numeric = true) => (
    <TextField
      id={`${base}-${key}`}
      label={label}
      optional
      hint={hint}
      error={submitted ? errors[key] : undefined}
      value={draft[key]}
      onChange={(e) => {
        const value = e.target.value;
        setDraft((d) => ({ ...d, [key]: value }));
      }}
      placeholder={placeholder}
      inputMode={numeric ? "numeric" : undefined}
      autoComplete="off"
      mono
    />
  );

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent size="lg">
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <DialogHeader
            title={`Alert rules of ${serverName}`}
            description="Which events this server sends to its channels, and when it raises a host alert. A project can replace the events with its own."
          />
          <DialogBody className="grid gap-6">
            {error !== null && (
              <Callout tone="danger" title="Not saved" actions={<StepUpAction error={error} />}>
                {error}
              </Callout>
            )}
            <div className="grid gap-4">
              <SwitchField
                id={`${base}-custom`}
                label="Choose the events"
                hint={custom ? undefined : `Off: the agent's default events (${DEFAULT_EVENTS.length}): what needs attention, without every routine success.`}
                checked={custom}
                onCheckedChange={setCustom}
              />
              {custom && <EventsField id={`${base}-events`} label="Events" help="An empty choice sends nothing." selected={events} onChange={setEvents} />}
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              {threshold("diskPercent", "Disk full at (%)", `Default ${DEFAULT_DISK_PERCENT}. Between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`, String(DEFAULT_DISK_PERCENT))}
              {threshold("memoryPercent", "Memory low at (% in use)", `Default ${DEFAULT_MEMORY_PERCENT}. Between ${PERCENT_RANGE.min} and ${PERCENT_RANGE.max}.`, String(DEFAULT_MEMORY_PERCENT))}
              {threshold("certWarnDays", "Warn about a certificate (days before)", `Default ${DEFAULT_CERT_WARN_DAYS}. Between ${CERT_DAYS_RANGE.min} and ${CERT_DAYS_RANGE.max}.`, String(DEFAULT_CERT_WARN_DAYS))}
              {threshold("cooldown", "Alert cooldown", `Default ${DEFAULT_COOLDOWN}. The same alert is not repeated within it. A number and a unit, for example 90s, 5m or 1h30m.`, DEFAULT_COOLDOWN, false)}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={pending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
