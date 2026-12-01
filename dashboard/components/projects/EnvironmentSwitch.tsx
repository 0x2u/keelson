import Link from "next/link";
import { FOCUS_RING } from "@/components/layout";
import { cn } from "@/lib/utils";

export interface EnvironmentSwitchItem {
  key: string;
  label: string;
  href: string;
  current: boolean;
}

/** The environment a service page is about, and the others it lives in as plain links: the same page, another environment. The current one is text, not a link. */
export function EnvironmentSwitch({ items }: { items: EnvironmentSwitchItem[] }) {
  return (
    <nav aria-label="Environment" className="flex max-w-[55%] shrink-0 items-baseline gap-4 overflow-x-auto py-2 text-sm">
      {items.map((e) =>
        e.current ? (
          <span key={e.key} aria-current="page" className="font-medium whitespace-nowrap">
            {e.label}
          </span>
        ) : (
          <Link key={e.key} href={e.href} className={cn("rounded-sm whitespace-nowrap text-muted-foreground hover:text-foreground", FOCUS_RING)}>
            {e.label}
          </Link>
        ),
      )}
    </nav>
  );
}
