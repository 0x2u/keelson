"use client";

import { CircleCheckIcon, CircleXIcon, InfoIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";

/** The toasts: bottom right, in the overlay surface, the state's colour on the icon only. */
export function Toaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme === "light" ? "light" : "dark"}
      position="bottom-right"
      gap={10}
      icons={{
        success: <CircleCheckIcon className="size-4 text-success-text" />,
        info: <InfoIcon className="size-4 text-info-text" />,
        warning: <TriangleAlertIcon className="size-4 text-warning-text" />,
        error: <CircleXIcon className="size-4 text-danger-text" />,
        loading: <LoaderCircleIcon className="size-4 animate-spin text-muted" />,
      }}
      toastOptions={{
        classNames: {
          toast: "glass !rounded-xl !bg-overlay !text-fg !shadow-pop !border-0 !font-sans !gap-3 !py-3.5",
          title: "!text-[13px] !font-semibold",
          description: "!text-[13px] !text-muted",
          actionButton: "!h-7 !rounded-md !bg-accent !px-2.5 !text-xs !font-medium !text-on-accent",
          cancelButton: "!h-7 !rounded-md !bg-raised !px-2.5 !text-xs !text-fg",
        },
      }}
    />
  );
}
