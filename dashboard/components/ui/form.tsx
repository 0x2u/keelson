"use client";

import { CheckIcon, ChevronDownIcon, KeyRoundIcon } from "lucide-react";
import { Checkbox as CheckboxPrimitive, Select as SelectPrimitive, Switch as SwitchPrimitive } from "radix-ui";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// One form convention: every field is a `Field` (label, control, hint, error, wired with aria-describedby/aria-invalid);
// a form validates as a whole (`noValidate`) and shows every error at once. A form marks the minority: `optional` where
// most fields are needed, `required` where most have defaults; never both in one form.

const CONTROL = cn(
  "w-full min-w-0 rounded-lg bg-sunken px-3 text-sm text-fg shadow-[inset_0_0_0_1px_var(--line-strong)] transition-[box-shadow,background-color]",
  "placeholder:text-faint hover:shadow-[inset_0_0_0_1px_var(--faint)]",
  "outline-none focus-visible:bg-surface focus-visible:shadow-[inset_0_0_0_1px_var(--accent),0_0_0_3px_var(--accent-soft)]",
  "disabled:cursor-not-allowed disabled:opacity-50",
  "aria-invalid:shadow-[inset_0_0_0_1px_var(--danger),0_0_0_3px_var(--danger-soft)]",
);

export function Input({ className, type = "text", ...props }: ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(CONTROL, "h-9 file:mr-3 file:border-0 file:bg-transparent file:text-sm file:font-medium", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(CONTROL, "min-h-20 py-2 leading-6", className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<"label">) {
  return <label data-slot="label" className={cn("text-[13px] leading-none font-medium text-fg select-none", className)} {...props} />;
}

/** The attributes that tie a control to its hint and its error. */
export function describeField(id: string, hint: boolean, error: string | undefined) {
  const ids: string[] = [];
  if (hint) ids.push(`${id}-hint`);
  if (error) ids.push(`${id}-error`);
  return { id, "aria-invalid": error ? true : undefined, "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined } as const;
}

/** A label, the control, its hint and its error. `group` is for a control made of several inputs (a fieldset). */
export function Field({
  id,
  label,
  hint,
  error,
  required,
  optional,
  group,
  aside,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  optional?: boolean;
  group?: boolean;
  /** Something at the right of the label (a link, a counter). */
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const marker = required ? <span className="font-normal text-faint"> (required)</span> : optional ? <span className="font-normal text-faint"> (optional)</span> : null;
  const Wrapper = group ? "fieldset" : "div";
  return (
    <Wrapper className={cn("grid min-w-0 gap-2", className)} aria-describedby={group ? describeField(id, Boolean(hint), error)["aria-describedby"] : undefined}>
      {group ? (
        <legend className="mb-2 flex w-full items-center justify-between gap-3 text-[13px] leading-none font-medium text-fg">
          <span>
            {label}
            {marker}
          </span>
          {aside}
        </legend>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor={id}>
            {label}
            {marker}
          </Label>
          {aside}
        </div>
      )}
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-xs leading-5 text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs font-medium text-danger-text">
          {error}
        </p>
      )}
    </Wrapper>
  );
}

type InputBase = Omit<ComponentProps<"input">, "id" | "className" | "aria-invalid" | "aria-describedby">;

/** A text input in a Field. `name` defaults to the id. */
export function TextField({ id, label, hint, error, required, optional, aside, className, inputClassName, mono, ...input }: InputBase & { id: string; label: ReactNode; hint?: ReactNode; error?: string; required?: boolean; optional?: boolean; aside?: ReactNode; className?: string; inputClassName?: string; mono?: boolean }) {
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required} optional={optional} aside={aside} className={className}>
      <Input name={id} spellCheck={false} {...input} {...describeField(id, Boolean(hint), error)} className={cn(mono && "font-mono text-[13px]", inputClassName)} />
    </Field>
  );
}

export function TextAreaField({ id, label, hint, error, required, optional, className, mono, ...input }: Omit<ComponentProps<"textarea">, "id" | "className" | "aria-invalid" | "aria-describedby"> & { id: string; label: ReactNode; hint?: ReactNode; error?: string; required?: boolean; optional?: boolean; className?: string; mono?: boolean }) {
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required} optional={optional} className={className}>
      <Textarea name={id} {...input} {...describeField(id, Boolean(hint), error)} className={cn(mono && "font-mono text-[13px]")} />
    </Field>
  );
}

/**
 * A write-only secret in a form that posts to an action. A stored value is never sent back: it shows as "Set" with Replace;
 * an empty input keeps it. The input's `name` is the id.
 */
export function SecretField({ id, label, isSet, hint, error, multiline, optional, extra }: { id: string; label: ReactNode; isSet: boolean; hint?: ReactNode; error?: string; multiline?: boolean; optional?: boolean; extra?: ReactNode }) {
  const [replacing, setReplacing] = useState(false);
  const showInput = !isSet || replacing || Boolean(error);
  return (
    <Field id={id} label={label} hint={hint} error={error} optional={optional}>
      {showInput ? (
        <div className="flex items-start gap-2">
          {multiline ? (
            <Textarea name={id} rows={4} autoComplete="off" spellCheck={false} className="font-mono text-xs" {...describeField(id, Boolean(hint), error)} />
          ) : (
            <Input name={id} type="password" autoComplete="off" {...describeField(id, Boolean(hint), error)} />
          )}
          {isSet && !error && (
            <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => setReplacing(false)}>
              Keep current
            </Button>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-3">
          <Badge tone="success">
            <KeyRoundIcon aria-hidden />
            Set
          </Badge>
          <Button type="button" size="sm" onClick={() => setReplacing(true)} aria-describedby={hint ? `${id}-hint` : undefined}>
            Replace
          </Button>
        </div>
      )}
      {extra}
    </Field>
  );
}

// --- Select ----------------------------------------------------------------------------------------------------------

export interface SelectOption {
  value: string;
  label: ReactNode;
  /** A second line or a hint at the right. */
  hint?: ReactNode;
  disabled?: boolean;
}

/** A select. Inside a form it posts `name`. */
export function Select({
  id,
  name,
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = "Choose…",
  disabled,
  required,
  className,
  ...aria
}: {
  id?: string;
  name?: string;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-label"?: string;
}) {
  return (
    <SelectPrimitive.Root name={name} value={value} defaultValue={defaultValue} onValueChange={onValueChange} disabled={disabled} required={required}>
      <SelectPrimitive.Trigger id={id} className={cn(CONTROL, "flex h-9 items-center justify-between gap-2 text-left data-[placeholder]:text-faint", className)} {...aria}>
        <span className="min-w-0 truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon>
          <ChevronDownIcon className="size-4 text-faint" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className="z-50 max-h-[min(24rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl bg-overlay shadow-pop data-[state=open]:animate-pop-in"
        >
          <SelectPrimitive.Viewport className="p-1.5">
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="relative flex cursor-default items-center gap-2 rounded-lg py-1.5 pr-8 pl-2.5 text-[13px] outline-none select-none data-[disabled]:opacity-45 data-[highlighted]:bg-raised"
              >
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                {o.hint && <span className="ml-auto truncate pl-3 text-xs text-faint">{o.hint}</span>}
                <SelectPrimitive.ItemIndicator className="absolute right-2.5">
                  <CheckIcon className="size-4 text-accent-text" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function SelectField({ id, label, hint, error, required, optional, className, ...select }: Omit<ComponentProps<typeof Select>, "id" | "aria-invalid" | "aria-describedby"> & { id: string; label: ReactNode; hint?: ReactNode; error?: string; optional?: boolean }) {
  return (
    <Field id={id} label={label} hint={hint} error={error} required={required} optional={optional} className={className}>
      <Select name={id} {...select} {...describeField(id, Boolean(hint), error)} />
    </Field>
  );
}

// --- Switch, checkbox, segmented -------------------------------------------------------------------------------------

export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 shadow-[inset_0_0_0_1px_var(--line-strong)] transition-colors outline-none",
        "bg-sunken data-[state=checked]:bg-accent data-[state=checked]:shadow-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:opacity-45",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-4 rounded-full bg-white shadow-sm transition-transform data-[state=checked]:translate-x-4" />
    </SwitchPrimitive.Root>
  );
}

/** A switch with its label and hint on one row: a setting that is on or off. */
export function SwitchField({ id, label, hint, className, ...props }: Omit<ComponentProps<typeof SwitchPrimitive.Root>, "id"> & { id: string; label: ReactNode; hint?: ReactNode }) {
  return (
    <div className={cn("flex items-start justify-between gap-6", className)}>
      <div className="grid gap-1">
        <Label htmlFor={id}>{label}</Label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs leading-5 text-muted">
            {hint}
          </p>
        )}
      </div>
      <Switch id={id} name={props.name ?? id} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
    </div>
  );
}

export function Checkbox({ className, ...props }: ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      className={cn(
        "peer flex size-4 shrink-0 items-center justify-center rounded-[5px] bg-sunken shadow-[inset_0_0_0_1px_var(--line-strong)] transition-colors outline-none",
        "data-[state=checked]:bg-accent data-[state=checked]:shadow-none data-[state=indeterminate]:bg-accent focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:opacity-45",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator>
        <CheckIcon className="size-3 text-white" strokeWidth={3} />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export function CheckboxField({ id, label, hint, className, ...props }: Omit<ComponentProps<typeof CheckboxPrimitive.Root>, "id"> & { id: string; label: ReactNode; hint?: ReactNode }) {
  return (
    <div className={cn("flex items-start gap-3", className)}>
      <Checkbox id={id} name={props.name ?? id} className="mt-0.5" aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      <div className="grid gap-1">
        <Label htmlFor={id}>{label}</Label>
        {hint && (
          <p id={`${id}-hint`} className="text-xs leading-5 text-muted">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

/** A choice of a few options shown side by side (a range, a view). */
export function Segmented<T extends string>({ value, onChange, options, label, size = "sm", className }: { value: T; onChange: (value: T) => void; options: readonly { value: T; label: ReactNode; disabled?: boolean }[]; label: string; size?: "xs" | "sm"; className?: string }) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex w-fit items-center gap-0.5 rounded-lg bg-sunken p-0.5 shadow-[inset_0_0_0_1px_var(--line)]", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            name={name}
            aria-checked={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "rounded-md px-2.5 font-medium whitespace-nowrap transition-all outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45",
              size === "xs" ? "h-6 text-xs" : "h-7 text-[13px]",
              on ? "bg-surface text-fg shadow-[0_1px_2px_rgb(0_0_0/0.2),0_0_0_1px_var(--line-strong)]" : "text-muted hover:text-fg",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Choices as cards (a door, a kind, a plan): radio semantics, a title and a line each. */
export function ChoiceCards<T extends string>({ value, onChange, options, label, columns = 2, className }: { value: T | null; onChange: (value: T) => void; options: readonly { value: T; title: ReactNode; description?: ReactNode; icon?: ReactNode; disabled?: boolean }[]; label: string; columns?: 2 | 3 | 4; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("grid gap-3", columns === 2 ? "sm:grid-cols-2" : columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2 lg:grid-cols-4", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "group flex items-start gap-3 rounded-xl bg-surface p-4 text-left shadow-card transition-all outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45",
              on ? "bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent)]" : "hover:bg-raised/50 hover:shadow-[0_0_0_1px_var(--line-strong)]",
            )}
          >
            {o.icon && <span className={cn("mt-0.5 shrink-0 [&_svg]:size-4", on ? "text-accent-text" : "text-faint")}>{o.icon}</span>}
            <span className="min-w-0">
              <span className="block text-sm font-medium text-fg">{o.title}</span>
              {o.description && <span className="mt-0.5 block text-[13px] leading-5 text-muted">{o.description}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}
