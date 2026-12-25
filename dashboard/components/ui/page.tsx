import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { MayLink } from "@/components/kit/access";
import type { Crumb } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

export type { Crumb };

/**
 * The head of a page: where it is (`crumbs`, the path above the current place), the title with its state beside it, one
 * line of facts (`meta`), and the page's actions at the right. `icon` is the tile of what the page is about.
 */
export function PageHeader({
  icon,
  title,
  status,
  description,
  meta,
  actions,
  crumbs,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  status?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  crumbs?: Crumb[];
  className?: string;
}) {
  return (
    <header data-slot="page-header" className={cn("mb-6", className)}>
      {crumbs && crumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mb-3">
          <ol className="flex flex-wrap items-center gap-1.5 text-[13px] text-faint">
            {crumbs.map((c, i) => (
              <li key={`${i}-${c.label}`} className="flex items-center gap-1.5">
                {i > 0 && <span aria-hidden>/</span>}
                {c.href ? (
                  <MayLink href={c.href} className="rounded-sm text-muted transition-colors hover:text-fg">
                    {c.label}
                  </MayLink>
                ) : (
                  <span aria-current="page" className="text-fg">
                    {c.label}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-3">
          {icon}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1 className="truncate text-xl leading-7 font-semibold text-fg">{title}</h1>
              {status}
            </div>
            {description && <div className="mt-0.5 max-w-3xl text-[13px] leading-5 text-muted">{description}</div>}
            {meta && <div className="mt-0.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[13px] text-muted [&_svg]:size-3.5 [&_svg]:text-faint">{meta}</div>}
          </div>
        </div>
        {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** One fact of a PageHeader's `meta` line: an icon and a value. */
export function MetaItem({ icon, children, className }: { icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** A block of a page with its heading. Sections stack in a `PageBody`. */
export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} aria-labelledby={headingId} className={cn("", className)}>
      {(title || actions) && (
        <div className="mb-2.5 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1 basis-80">
            {title && (
              <h2 id={headingId} className="text-sm leading-5 font-semibold text-fg">
                {title}
              </h2>
            )}
            {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** The column of a page: sections separated evenly. */
export function PageBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("space-y-8", className)} {...props} />;
}

/** A link inside text. */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn("rounded-sm font-medium text-accent-text underline-offset-4 hover:underline", className)} {...props} />;
}
