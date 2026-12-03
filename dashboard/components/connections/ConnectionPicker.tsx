"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { assignConnectionAction } from "@/app/connections-actions";
import { ConnectionDialog } from "@/components/connections/ConnectionDialog";
import { TypeIcon } from "@/components/connections/parts";
import { reportOutcome } from "@/components/connections/report";
import { toastActionError } from "@/components/kit/actions";
import { Field, Select, describeField } from "@/components/ui/form";
import { splitConnectionRef, type AssignableServer, type PickerData } from "@/lib/connections-core";

const NONE = "__none__";
const ADD = "__add__";

export interface ConnectionPickerProps {
  id: string;
  label: ReactNode;
  /** From `loadPickerData(slot, serverId)` (lib/connections.ts), read by the page that renders the picker. */
  data: PickerData;
  /** The servers the Add dialog may assign the new connection to. Leave it out (or empty) when `data.serverId` is set: the new connection goes to that server. */
  servers?: AssignableServer[];
  /** The "<type>/<name>" chosen, or null for none. The parent holds it. */
  value: string | null;
  /**
   * Called with the connection chosen ("telegram/ops"), the one just added, or null for "None". A connection that exists but is
   * not on `data.serverId` yet is assigned to it first, so that the file the parent writes refers to something the server
   * holds; the parent is not called when that fails. The parent writes the reference into the file it belongs to (a configuration
   * PATCH) and refreshes the page: the picker only chooses.
   */
  onChange: (ref: string | null) => void | Promise<void>;
  /** Whether "None" is offered (default true). */
  allowNone?: boolean;
  /** References the list leaves out: what a multiple choice already holds. */
  exclude?: readonly string[];
  /** The text of the "+ Add" entry: "Add a bot". */
  addLabel?: string;
  placeholder?: string;
  help?: ReactNode;
  error?: string;
  disabled?: boolean;
}

/**
 * The one control that puts a connection into a slot of a file (a server's or a project's notification channels, a backup
 * destination, a publication, a service's `uses`, a source, a DNS provider). It offers the connections of the types the slot
 * accepts, "None", and "+ Add", which opens the creation dialog without leaving the page and hands the new connection back.
 */
export function ConnectionPicker({ id, label, data, servers = [], value, onChange, allowNone = true, exclude = [], addLabel, placeholder = "Choose a connection", help, error, disabled }: ConnectionPickerProps) {
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState(false);
  const options = data.options.filter((o) => !exclude.includes(o.ref) || o.ref === value);
  const accepted = data.types.map((t) => t.name).join(", ");

  async function choose(next: string) {
    if (next === ADD) {
      setAdding(true);
      return;
    }
    const ref = next === NONE ? null : next;
    if (ref !== null && data.serverId !== undefined && !options.find((o) => o.ref === ref)?.assigned) {
      const parts = splitConnectionRef(ref);
      if (!parts) return;
      setPending(true);
      try {
        const r = await assignConnectionAction({ type: parts.type, name: parts.name, servers: [data.serverId] });
        if (!r.ok) {
          toastActionError(`Could not put ${ref} on this server`, r.error);
          return;
        }
        reportOutcome(`Assigned ${ref}`, r.value);
        if (r.value.servers.some((s) => !s.ok)) return;
      } catch {
        toast.error("The request failed before the dashboard answered.");
        return;
      } finally {
        setPending(false);
      }
    }
    await onChange(ref);
  }

  return (
    <>
      <Field id={id} label={label} hint={help} error={error}>
        <Select
          {...describeField(id, Boolean(help), error)}
          value={value ?? (allowNone ? NONE : "")}
          onValueChange={(v) => void choose(v)}
          disabled={disabled || pending}
          placeholder={pending ? "Putting it on the server…" : placeholder}
          options={[
            ...(allowNone ? [{ value: NONE, label: <span className="text-muted">None</span> }] : []),
            ...options.map((o) => ({
              value: o.ref,
              label: (
                <span className="flex min-w-0 items-center gap-2">
                  <TypeIcon type={o.type} size="sm" className="size-5 rounded-md [&_svg]:size-3" />
                  <span className="truncate font-mono text-[12.5px]">{o.ref}</span>
                </span>
              ),
              ...(o.assigned ? {} : { hint: "not on this server yet" }),
            })),
            ...(data.types.length > 0 ? [{ value: ADD, label: <span className="font-medium text-accent-text">{addLabel ?? `+ Add (${accepted})`}</span> }] : []),
          ]}
        />
      </Field>
      {adding && (
        <ConnectionDialog
          mode="create"
          types={data.types}
          servers={data.serverId === undefined ? servers : []}
          assignTo={data.serverId === undefined ? [] : [data.serverId]}
          github={data.github}
          onClose={() => setAdding(false)}
          onDone={(ref) => void onChange(ref)}
        />
      )}
    </>
  );
}
