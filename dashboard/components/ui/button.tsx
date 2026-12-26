import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircleIcon } from "lucide-react";
import { Slot } from "radix-ui";
import { Children, isValidElement, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const buttonVariants = cva(
  [
    "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap select-none",
    "transition-[color,background-color,transform] duration-75 active:translate-y-px",
    "outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas",
    "disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        /** The one action of a surface. */
        primary:
          "bg-fg text-canvas hover:bg-fg/85",
        /** Every other action. */
        secondary: "bg-surface text-fg shadow-key hover:bg-overlay active:bg-raised active:shadow-[inset_0_0_0_1px_var(--line-strong)]",
        /** Quiet actions in toolbars and rows. */
        ghost: "text-muted hover:bg-raised hover:text-fg",
        /** Irreversible: removes, stops, overwrites. */
        danger: "bg-danger text-white hover:bg-danger/85 dark:text-[#2b0605]",
        /** A destructive action that is not the focus of its surface. */
        "danger-ghost": "text-danger-text hover:bg-danger-soft",
        link: "h-auto px-0 text-accent-text underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-7 rounded-md px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 px-2.5 text-[13px]",
        md: "h-8 px-3 text-[13px]",
        lg: "h-10 px-4 text-sm",
        icon: "size-8",
        "icon-sm": "size-8",
        "icon-xs": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type ButtonProps = ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /** Busy: a spinner replaces the leading icon (or leads the label), and the button is disabled. */
    loading?: boolean;
  };

/** A button. One `primary` per surface; `asChild` renders a link (or anything) with the same look. */
export function Button({ className, variant, size, asChild = false, loading = false, disabled, children, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  let content = children;
  if (loading && !asChild) {
    const parts = Children.toArray(children);
    const leadingIcon = parts.length > 1 && isValidElement(parts[0]) && typeof parts[0].type !== "string";
    content = (
      <>
        <LoaderCircleIcon className="animate-spin" aria-hidden />
        {leadingIcon ? parts.slice(1) : parts}
      </>
    );
  }
  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size }), className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {content}
    </Comp>
  );
}
