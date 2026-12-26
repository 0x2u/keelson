import Link from "next/link";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** A table on a card. The hairlines are on the cells: a line drawn by the row as well would show twice through its transparency. Wrap in `<Card>` (it scrolls sideways when narrow); rows link with `RowLink` in their first cell. */
export function Table({ className, ...props }: ComponentProps<"table">) {
  return (
    <div className="relative w-full overflow-x-auto">
      <table data-slot="table" className={cn("w-full caption-bottom border-separate border-spacing-0 text-[13px]", className)} {...props} />
    </div>
  );
}

export function THead({ className, ...props }: ComponentProps<"thead">) {
  return <thead className={cn("[&>tr>*]:border-b [&>tr>*]:bg-sunken [&>tr]:hover:bg-transparent", className)} {...props} />;
}

export function TBody({ className, ...props }: ComponentProps<"tbody">) {
  return <tbody className={cn("[&>tr:not(:last-child)>*]:border-b", className)} {...props} />;
}

export function TR({ className, ...props }: ComponentProps<"tr">) {
  return <tr className={cn("relative transition-colors hover:bg-sunken has-[a[data-row-link]:focus-visible]:bg-raised", className)} {...props} />;
}

export function TH({ className, ...props }: ComponentProps<"th">) {
  return <th scope="col" className={cn("narrow h-7 px-3 text-left align-middle text-xs font-normal whitespace-nowrap text-faint first:pl-4 last:pr-4", className)} {...props} />;
}

export function TD({ className, ...props }: ComponentProps<"td">) {
  return <td className={cn("px-3 py-2 align-middle first:pl-4 last:pr-4", className)} {...props} />;
}

/** The link of a whole row (or card): put it on the row's main text; its hit area covers the nearest `relative` parent. */
export function RowLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link data-row-link className={cn("font-medium text-fg outline-none after:absolute after:inset-0 after:content-[''] hover:underline hover:underline-offset-4", className)} {...props} />;
}
