"use client";

import { PlusIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { setChannelsAction } from "@/app/notifications-actions";
import { ConnectionPicker } from "@/components/connections/ConnectionPicker";
import { ConnectionName, TypeIcon } from "@/components/connections/parts";
import { StepUpAction, useOpAction } from "@/components/kit/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Callout } from "@/components/ui/feedback";
import { Field, SwitchField } from "@/components/ui/form";
import type { PickerData } from "@/lib/connections-core";
import { DEFAULT_EVENTS, type NotificationSlot } from "@/lib/notifications-core";
import { EventsField } from "@/components/notifications/EventsField";

export interface SlotEditorProps {
  slot: NotificationSlot;
  /** The hash of the file the values were read from: a file changed since is refused, not overwritten. */
  hash: string;
  channels: readonly string[];
  /** A project's own events; empty means the server's. A server's events have their own form. */
  events: readonly string[];
  /** From `loadPickerData("notifications", serverId)`. */
  picker: PickerData;
  onDone: () => void;
  onCancel: () => void;
}

/**
 * The form of one slot: the connections that get the events, chosen with the connection picker (a connection that is not on
 * the server yet is put on it first), and for a project the events that replace the server's. Nothing is written until Save.
 */
export function SlotEditorForm({ slot, hash, channels: held, events: heldEvents, picker, onDone, onCancel }: SlotEditorProps) {
  const base = useId();
  const { pending, error, run } = useOpAction();
  const [channels, setChannels] = useState<string[]>([...held]);
  const [custom, setCustom] = useState(heldEvents.length > 0);
  const [events, setEvents] = useState<string[]>(heldEvents.length > 0 ? [...heldEvents] : [...DEFAULT_EVENTS]);
  const project = slot.kind === "project";

  function save() {
    run(
      () =>
        setChannelsAction({
          serverId: slot.serverId,
          scope: slot.kind,
          ...(slot.kind === "project" ? { project: slot.project } : {}),
          channels,
          ...(project ? { events: custom && events.length > 0 ? events : null } : {}),
          baseHash: hash,
        }),
      (o) => {
        toast.success(o.unchanged ? "Nothing to change" : "Saved");
        onDone();
      },
    );
  }

  return (
    // Not a <form>: the picker's "Add" dialog holds a form of its own, and a submit inside a portal reaches the form around it in React.
    <div className="flex min-h-0 flex-1 flex-col" data-slot="notification-slot-editor" data-slot-kind={slot.kind}>
      <DialogBody className="grid gap-6">
        {error !== null && (
          <Callout tone="danger" title="Not saved" actions={<StepUpAction error={error} />}>
            {error}
          </Callout>
        )}

        <Field id={`${base}-channels`} label="Channels" group hint={project ? "Leave it empty to follow the server's channels." : "Leave it empty to send nothing: events are only logged."}>
          {channels.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-muted">{project ? "Uses the server's channels." : "No channel."}</p>
          ) : (
            <ul className="divide-y overflow-hidden rounded-xl bg-sunken/50 shadow-[inset_0_0_0_1px_var(--line)]">
              {channels.map((ref) => (
                <li key={ref} className="flex items-center gap-3 px-3 py-2">
                  <TypeIcon type={ref.split("/")[0] ?? ""} size="sm" />
                  <ConnectionName refText={ref} className="min-w-0 flex-1 truncate text-[13px]" />
                  {picker.options.find((o) => o.ref === ref)?.assigned === false && <span className="text-xs text-warning-text">Will be put on this server</span>}
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${ref}`} onClick={() => setChannels(channels.filter((c) => c !== ref))}>
                    <XIcon aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Field>

        <ConnectionPicker
          id={`${base}-add`}
          label={
            <span className="inline-flex items-center gap-1.5">
              <PlusIcon aria-hidden className="size-3.5 text-faint" /> Add a channel
            </span>
          }
          data={picker}
          value={null}
          allowNone={false}
          exclude={channels}
          addLabel="+ Add a connection"
          placeholder="Choose a connection"
          onChange={(ref) => {
            if (ref !== null && !channels.includes(ref)) setChannels([...channels, ref]);
          }}
          disabled={pending}
        />

        {project && (
          <div className="grid gap-4">
            <SwitchField id={`${base}-custom`} label="Choose the events for this project" hint="Off: the project is told about the server's events." checked={custom} onCheckedChange={setCustom} />
            {custom && <EventsField id={`${base}-events`} label="Events" help="Only these are sent for this project." selected={events} onChange={setEvents} />}
          </div>
        )}
      </DialogBody>

      <DialogFooter>
        <Button type="button" variant="ghost" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" variant="primary" loading={pending} onClick={save}>
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}

export function SlotEditor({ title, description, ...props }: SlotEditorProps & { title: string; description: string }) {
  return (
    <Dialog open onOpenChange={(open) => !open && props.onCancel()}>
      <DialogContent size="lg">
        <DialogHeader title={title} description={description} />
        <SlotEditorForm {...props} />
      </DialogContent>
    </Dialog>
  );
}
