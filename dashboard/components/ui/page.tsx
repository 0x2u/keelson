import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { MayLink } from "@/components/kit/access";
import type { Crumb } from "@/lib/nav-core";
import { cn } from "@/lib/utils";

export type { Crumb };

/**
 * The head of a page: a bar that stays at the top while the page scrolls, so that the state of what is open and the actions on
 * it are always at hand. It says where the page is (`crumbs`, the path above it), the title with its state beside it, a line of
 * facts (`meta`), and holds the actions at the right. `description` is under the bar, and scrolls away.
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
  // The last step is the page itself: the title says it.
  const above = crumbs?.filter((c, i) => c.href !== undefined || i < crumbs.length - 1) ?? [];
  return (
    <>
      <header data-slot="page-header" className={cn("z-30 -mx-4 mb-5 border-b bg-canvas px-4 py-2 md:-mx-6 md:px-6 lg:sticky lg:top-0", className)}>
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                {above.length > 0 && (
                  <nav aria-label="Breadcrumb">
                    <ol className="flex flex-wrap items-center gap-1.5 text-[13px] text-faint">
                      {above.map((c, i) => (
                        <li key={`${i}-${c.label}`} className="flex items-center gap-1.5">
                          {c.href ? (
                            <MayLink href={c.href} className="rounded-sm text-muted transition-colors hover:text-fg">
                              {c.label}
                            </MayLink>
                          ) : (
                            <span className="text-muted">{c.label}</span>
                          )}
                          <span aria-hidden>/</span>
                        </li>
                      ))}
                    </ol>
                  </nav>
                )}
                <h1 className={cn("truncate text-[15px] leading-6 font-semibold text-fg", above.length > 0 && "-ml-1")}>{title}</h1>
                {status}
              </div>
              {meta && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-muted [&_svg]:size-3.5 [&_svg]:text-faint">{meta}</div>}
            </div>
          </div>
          {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      </header>
      {description && <div className="-mt-1 mb-5 max-w-3xl text-[13px] leading-5 text-muted">{description}</div>}
    </>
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
    <section id={id} aria-labelledby={headingId} className={cn(id && "scroll-mt-32", className)}>
      {(title || actions) && (
        <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0 flex-1 basis-80">
            {title && (
              <h2 id={headingId} className="text-[13px] leading-5 font-semibold text-fg">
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
  return <div className={cn("space-y-6", className)} {...props} />;
}

/**
 * The body of a page and, on a wide screen, what helps to read it at its side: what changed, what needs a look, the log. A
 * narrower screen does not show the side, whose content always has a page of its own; `stack` puts it under the body instead,
 * for a page that is cut in two.
 */
export function WithAside({ aside, stack = false, children }: { aside: ReactNode; stack?: boolean; children: ReactNode }) {
  return (
    <div data-wide className="wide:grid wide:max-w-[2600px] wide:grid-cols-[minmax(0,1fr)_minmax(0,36%)] wide:items-start wide:gap-6">
      <div className="max-w-[1440px] min-w-0 wide:max-w-none">{children}</div>
      <div className={cn("min-w-0 space-y-6", stack ? "max-w-[1440px] max-wide:mt-6" : "max-wide:hidden")}>{aside}</div>
    </div>
  );
}

/** A link inside text. */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={cn("rounded-sm font-medium text-accent-text underline-offset-4 hover:underline", className)} {...props} />;
}
