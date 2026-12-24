"use client";

import { XIcon } from "lucide-react";
import { AlertDialog as AlertPrimitive, Dialog as DialogPrimitive } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

const OVERLAY = "fixed inset-0 z-50 bg-black/35 data-[state=open]:animate-fade-in data-[state=closed]:animate-fade-out dark:bg-black/50";
const CONTENT = cn(
  "fixed top-[12vh] left-1/2 z-50 flex max-h-[80vh] w-[calc(100%-2rem)] -translate-x-1/2 flex-col overflow-hidden rounded-2xl bg-overlay shadow-pop outline-none glass",
  "data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out",
);
const WIDTH = { sm: "max-w-sm", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" } as const;

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

/** A dialog. Put DialogHeader, a DialogBody and a DialogFooter inside; the body scrolls when it is long. */
export function DialogContent({ className, children, size = "md", hideClose = false, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { size?: keyof typeof WIDTH; hideClose?: boolean }) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className={OVERLAY} />
      <DialogPrimitive.Content className={cn(CONTENT, WIDTH[size], className)} {...props}>
        {children}
        {!hideClose && (
          <DialogPrimitive.Close className="absolute top-4 right-4 flex size-7 items-center justify-center rounded-md text-faint transition-colors hover:bg-raised hover:text-fg" aria-label="Close">
            <XIcon className="size-4" />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ title, description, className }: { title: ReactNode; description?: ReactNode; className?: string }) {
  return (
    <div className={cn("px-6 pt-5 pb-4 pr-12", className)}>
      <div className="min-w-0">
        <DialogPrimitive.Title className="text-base leading-6 font-semibold text-fg">{title}</DialogPrimitive.Title>
        {description ? (
          <DialogPrimitive.Description className="mt-1 text-[13px] leading-5 text-muted">{description}</DialogPrimitive.Description>
        ) : (
          <DialogPrimitive.Description className="sr-only">{typeof title === "string" ? title : "Dialog"}</DialogPrimitive.Description>
        )}
      </div>
    </div>
  );
}

export function DialogBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("min-h-0 flex-1 overflow-y-auto px-6 pb-5", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center justify-end gap-2 border-t px-6 py-3.5", className)} {...props} />;
}

// --- Alert dialogs: a decision that must be answered (confirmations). ------------------------------------------------------

export const AlertDialog = AlertPrimitive.Root;
export const AlertDialogTrigger = AlertPrimitive.Trigger;
export const AlertDialogCancel = AlertPrimitive.Cancel;
export const AlertDialogAction = AlertPrimitive.Action;

export function AlertDialogContent({ className, children, size = "md", ...props }: ComponentProps<typeof AlertPrimitive.Content> & { size?: keyof typeof WIDTH }) {
  return (
    <AlertPrimitive.Portal>
      <AlertPrimitive.Overlay className={OVERLAY} />
      <AlertPrimitive.Content className={cn(CONTENT, WIDTH[size], className)} {...props}>
        {children}
      </AlertPrimitive.Content>
    </AlertPrimitive.Portal>
  );
}

export function AlertDialogHeader({ title, description, tone = "default", className }: { title: ReactNode; description?: ReactNode; tone?: "default" | "danger"; className?: string }) {
  return (
    <div className={cn("px-6 pt-5 pb-4", className)}>
      <AlertPrimitive.Title className={cn("text-base leading-6 font-semibold", tone === "danger" ? "text-danger-text" : "text-fg")}>{title}</AlertPrimitive.Title>
      <AlertPrimitive.Description asChild>
        <div className={cn("mt-1 text-[13px] leading-5 text-muted", description === undefined && "sr-only")}>{description ?? (typeof title === "string" ? title : "Confirm")}</div>
      </AlertPrimitive.Description>
    </div>
  );
}
