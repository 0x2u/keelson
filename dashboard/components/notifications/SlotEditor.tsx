"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { setChannelsAction } from "@/app/notifications-actions";
import { ConnectionPicker } from "@/components/connections/ConnectionPicker";
import { EventsField } from "@/components/notifications/EventsField";
import { FieldShell, SwitchField } from "@/components/forms/fields";
import { Notice } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StepUpAction } from "@/components/unlock";
import { useOpAction } from "@/components/useOpAction";
import type { PickerData } from "@/lib/connections-core";
import { ICONS } from "@/lib/icons";
import { DEFAULT_EVENTS, type NotificationSlot } from "@/lib/notifications-core";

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
  const toServer = (ref: string) => picker.options.find((o) => o.ref === ref)?.assigned === false;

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
    <div className="grid gap-5" data-slot="notification-slot-editor" data-slot-kind={slot.kind}>
      {error !== null && (
        <Notice title="Not saved" action={<StepUpAction error={error} />}>
          {error}
        </Notice>
      )}

      <FieldShell id={`${base}-channels`} label="Channels" group help={project ? "Leave it empty to follow the server's channels." : "Leave it empty to send nothing: events are only logged."}>
        {channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">{project ? "Uses the server's channels." : "No channel."}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {channels.map((ref) => (
              <li key={ref} className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="font-mono">
                  <ICONS.notification />
                  {ref}
                </Badge>
                {toServer(ref) && <span className="text-xs text-muted-foreground">Will be put on this server</span>}
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${ref}`} onClick={() => setChannels(channels.filter((c) => c !== ref))}>
                  <ICONS.remove />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </FieldShell>

      <ConnectionPicker
        id={`${base}-add`}
        label="Add a channel"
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
        <>
          <SwitchField id={`${base}-custom`} label="Choose the events for this project" help="Off: the project is told about the server's events." checked={custom} onChange={setCustom} />
          {custom && <EventsField id={`${base}-events`} label="Events" help="Only these are sent for this project." selected={events} onChange={setEvents} />}
        </>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" loading={pending} onClick={save}>
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}

export function SlotEditor({ title, description, ...props }: SlotEditorProps & { title: string; description: string }) {
  return (
    <Dialog open onOpenChange={(open) => !open && props.onCancel()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <SlotEditorForm {...props} />
      </DialogContent>
    </Dialog>
  );
}
