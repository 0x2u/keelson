"use client";

import { XIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { NEXT_STEPS_COOKIE, type StartedStep } from "@/lib/get-started-core";

/** Over the console, what an installation that runs something would still gain from: gone step by step, or at once when it is hidden. */
export function NextSteps({ steps }: { steps: StartedStep[] }) {
  const router = useRouter();
  return (
    <section aria-label="Left to set up" className="flex shrink-0 items-start gap-3 border-b bg-sunken px-3 py-2 text-[13px]">
      <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-muted">Left to set up</span>
        {steps.map((s) => (
          <Link key={s.id} href={s.href} title={s.detail} className="font-medium text-accent-text hover:underline hover:underline-offset-4">
            {s.title}
          </Link>
        ))}
      </p>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label="Hide what is left to set up"
        title="Hide"
        onClick={() => {
          document.cookie = `${NEXT_STEPS_COOKIE}=hidden; path=/; max-age=31536000; samesite=lax`;
          router.refresh();
        }}
      >
        <XIcon aria-hidden />
      </Button>
    </section>
  );
}
