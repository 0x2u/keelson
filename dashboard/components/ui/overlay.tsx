"use client";

import { CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { ContextMenu as ContextPrimitive, Dialog as SheetPrimitive, DropdownMenu as MenuPrimitive, Popover as PopoverPrimitive, Tooltip as TooltipPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

const POP = "z-50 rounded-lg bg-overlay text-fg shadow-pop outline-none data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out";

// --- Sheet: a panel that slides in from the right (details, long forms, the notifications). -------------------------------

export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;
export const SheetClose = SheetPrimitive.Close;

export function SheetContent({ className, children, title, description, actions, width = "max-w-md", ...props }: ComponentProps<typeof SheetPrimitive.Content> & { title: ReactNode; description?: ReactNode; actions?: ReactNode; width?: string }) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out dark:bg-black/50" />
      <SheetPrimitive.Content
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex w-full flex-col overflow-hidden bg-overlay shadow-pop outline-none data-[state=open]:animate-slide-in-right data-[state=closed]:animate-slide-out-right",
          width,
          className,
        )}
        {...props}
      >
        <div className="flex items-start gap-3 border-b px-4 py-4">
          <div className="min-w-0 flex-1">
            <SheetPrimitive.Title className="text-base font-semibold">{title}</SheetPrimitive.Title>
            <SheetPrimitive.Description className={cn("mt-0.5 text-[13px] text-muted", !description && "sr-only")}>{description ?? (typeof title === "string" ? title : "Panel")}</SheetPrimitive.Description>
          </div>
          {actions}
          <SheetPrimitive.Close className="flex size-7 items-center justify-center rounded-md text-faint transition-colors hover:bg-raised hover:text-fg" aria-label="Close">
            <XIcon className="size-4" />
          </SheetPrimitive.Close>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

// --- Menu ------------------------------------------------------------------------------------------------------------

export const Menu = MenuPrimitive.Root;
export const MenuTrigger = MenuPrimitive.Trigger;
export const MenuGroup = MenuPrimitive.Group;
export const MenuRadioGroup = MenuPrimitive.RadioGroup;
export const MenuSub = MenuPrimitive.Sub;

export function MenuContent({ className, sideOffset = 6, align = "end", ...props }: ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content sideOffset={sideOffset} align={align} className={cn(POP, "max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-48 overflow-y-auto p-1", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

const ITEM =
  "relative flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:bg-raised [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-faint data-[highlighted]:[&_svg]:text-fg";

const DANGER = "text-danger-text data-[highlighted]:bg-danger-soft [&_svg]:text-danger-text";

export function MenuItem({ className, tone, ...props }: ComponentProps<typeof MenuPrimitive.Item> & { tone?: "danger" }) {
  return <MenuPrimitive.Item className={cn(ITEM, tone === "danger" && DANGER, className)} {...props} />;
}

export function MenuRadioItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem className={cn(ITEM, "pr-8", className)} {...props}>
      {children}
      <MenuPrimitive.ItemIndicator className="absolute right-2.5">
        <CheckIcon className="size-4 text-accent-text!" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.RadioItem>
  );
}

export function MenuCheckboxItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem className={cn(ITEM, "pr-8", className)} {...props}>
      {children}
      <MenuPrimitive.ItemIndicator className="absolute right-2.5">
        <CheckIcon className="size-4 text-accent-text!" />
      </MenuPrimitive.ItemIndicator>
    </MenuPrimitive.CheckboxItem>
  );
}

export function MenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.Label>) {
  return <MenuPrimitive.Label className={cn("px-2 pt-1.5 pb-1 text-xs font-medium text-faint", className)} {...props} />;
}

export function MenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn("-mx-1 my-1 h-px bg-line", className)} {...props} />;
}

export function MenuSubTrigger({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.SubTrigger>) {
  return (
    <MenuPrimitive.SubTrigger className={cn(ITEM, "data-[state=open]:bg-raised", className)} {...props}>
      {children}
      <ChevronRightIcon className="ml-auto" />
    </MenuPrimitive.SubTrigger>
  );
}

export function MenuSubContent({ className, ...props }: ComponentProps<typeof MenuPrimitive.SubContent>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent className={cn(POP, "min-w-44 p-1", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

/** A keyboard hint at the right of a menu item. */
export function MenuShortcut({ className, ...props }: ComponentProps<"span">) {
  return <span className={cn("ml-auto pl-4 font-mono text-[11px] text-faint", className)} {...props} />;
}

// --- Context menu: the menu of a right click, a long press or the menu key. The same look as a menu. -----------------------

export const ContextMenu = ContextPrimitive.Root;
export const ContextMenuTrigger = ContextPrimitive.Trigger;
export const ContextMenuSub = ContextPrimitive.Sub;
export const ContextMenuRadioGroup = ContextPrimitive.RadioGroup;

export function ContextMenuContent({ className, ...props }: ComponentProps<typeof ContextPrimitive.Content>) {
  return (
    <ContextPrimitive.Portal>
      <ContextPrimitive.Content collisionPadding={8} className={cn(POP, "max-h-[var(--radix-context-menu-content-available-height)] w-60 overflow-y-auto p-1", className)} {...props} />
    </ContextPrimitive.Portal>
  );
}

export function ContextMenuItem({ className, tone, ...props }: ComponentProps<typeof ContextPrimitive.Item> & { tone?: "danger" }) {
  return <ContextPrimitive.Item className={cn(ITEM, tone === "danger" && DANGER, className)} {...props} />;
}

export function ContextMenuRadioItem({ className, children, ...props }: ComponentProps<typeof ContextPrimitive.RadioItem>) {
  return (
    <ContextPrimitive.RadioItem className={cn(ITEM, "pr-8", className)} {...props}>
      {children}
      <ContextPrimitive.ItemIndicator className="absolute right-2.5">
        <CheckIcon className="size-4 text-accent-text!" />
      </ContextPrimitive.ItemIndicator>
    </ContextPrimitive.RadioItem>
  );
}

export function ContextMenuLabel({ className, ...props }: ComponentProps<typeof ContextPrimitive.Label>) {
  return <ContextPrimitive.Label className={cn("px-2 pt-1.5 pb-1 text-xs font-medium text-faint", className)} {...props} />;
}

export function ContextMenuSeparator({ className, ...props }: ComponentProps<typeof ContextPrimitive.Separator>) {
  return <ContextPrimitive.Separator className={cn("-mx-1 my-1 h-px bg-line", className)} {...props} />;
}

export function ContextMenuSubTrigger({ className, children, ...props }: ComponentProps<typeof ContextPrimitive.SubTrigger>) {
  return (
    <ContextPrimitive.SubTrigger className={cn(ITEM, "data-[state=open]:bg-raised", className)} {...props}>
      {children}
      <ChevronRightIcon className="ml-auto" />
    </ContextPrimitive.SubTrigger>
  );
}

export function ContextMenuSubContent({ className, ...props }: ComponentProps<typeof ContextPrimitive.SubContent>) {
  return (
    <ContextPrimitive.Portal>
      <ContextPrimitive.SubContent collisionPadding={8} className={cn(POP, "max-w-80 min-w-44 p-1", className)} {...props} />
    </ContextPrimitive.Portal>
  );
}

// --- Popover ---------------------------------------------------------------------------------------------------------

export const Popover = PopoverPrimitive.Root;
export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

export function PopoverContent({ className, sideOffset = 6, align = "start", ...props }: ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content sideOffset={sideOffset} align={align} className={cn(POP, "w-80 p-4", className)} {...props} />
    </PopoverPrimitive.Portal>
  );
}

// --- Tooltip ---------------------------------------------------------------------------------------------------------

export const TooltipProvider = TooltipPrimitive.Provider;

/** A short explanation on hover and focus. The trigger must be focusable (wrap a disabled control in DisabledWithReason). */
export function Tooltip({ content, children, side = "top", align = "center", delay }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right"; align?: "start" | "center" | "end"; delay?: number }) {
  if (content === null || content === undefined || content === "") return <>{children}</>;
  return (
    <TooltipPrimitive.Root delayDuration={delay}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          side={side}
          align={align}
          sideOffset={6}
          className="z-[60] max-w-xs rounded-md bg-fg px-2 py-1 text-xs leading-4.5 text-canvas shadow-pop data-[state=closed]:animate-fade-out data-[state=delayed-open]:animate-pop-in"
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
