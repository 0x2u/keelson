import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A surface on the canvas, edged by a hairline. `interactive` is a card that is a link: its edge is stronger on hover. */
export function Card({ className, interactive, ...props }: ComponentProps<"div"> & { interactive?: boolean }) {
  return (
    <div
      data-slot="card"
      className={cn(
        "relative min-w-0 rounded-xl bg-surface shadow-card",
        interactive && "transition-shadow hover:shadow-[0_0_0_1px_var(--line-strong)]",
        className,
      )}
      {...props}
    />
  );
}

/** The head of a card: a title, an optional description under it, actions at the right. */
export function CardHeader({
  title,
  description,
  actions,
  className,
  titleAs: Title = "h2",
  id,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  titleAs?: "h2" | "h3";
  id?: string;
}) {
  return (
    <div data-slot="card-header" className={cn("flex items-start gap-3 px-4 pt-3 pb-2.5", className)}>
      <div className="min-w-0 flex-1">
        <Title id={id} className="text-[13px] leading-6 font-semibold text-fg">
          {title}
        </Title>
        {description && <div className="text-[13px] leading-5 text-muted">{description}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

export function CardBody({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-body" className={cn("px-4 pb-4", className)} {...props} />;
}

/** The bottom bar of a card: a hint at the left, actions at the right. */
export function CardFooter({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-footer" className={cn("flex flex-wrap items-center justify-end gap-2 border-t px-4 py-2.5", className)} {...props} />;
}

/** Rows inside a card, separated by hairlines and flush with its edges. */
export function CardList({ className, ...props }: ComponentProps<"ul">) {
  return <ul data-slot="card-list" className={cn("divide-y border-t", className)} {...props} />;
}

export function CardRow({ className, ...props }: ComponentProps<"li">) {
  return <li data-slot="card-row" className={cn("flex items-center gap-3 px-4 py-2.5", className)} {...props} />;
}
