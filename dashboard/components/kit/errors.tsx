"use client";

import { ArrowLeftIcon, RotateCwIcon, ServerCrashIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";

/** A page failed while rendering (error.tsx). The digest finds the matching server log line. */
export function RouteError({ error, reset, back }: { error: Error & { digest?: string }; reset: () => void; back?: { href: string; label: string } }) {
  return (
    <EmptyState
      size="page"
      icon={<ServerCrashIcon />}
      title="This page could not be displayed"
      description={
        <>
          Something failed in the dashboard while loading it. Your servers are not affected.
          {error.digest && <span className="mt-2 block font-mono text-xs text-faint">ref {error.digest}</span>}
        </>
      }
      actions={
        <>
          <Button onClick={reset}>
            <RotateCwIcon /> Try again
          </Button>
          {back && (
            <Button variant="ghost" asChild>
              <Link href={back.href}>
                <ArrowLeftIcon /> {back.label}
              </Link>
            </Button>
          )}
        </>
      }
    />
  );
}

/** What a page shows when the thing it is about could not be read: the cause, and a way out. */
export function LoadError({ title, back, children }: { title: string; back: { href: string; label: string }; children: ReactNode }) {
  return (
    <EmptyState
      size="page"
      icon={<ServerCrashIcon />}
      title={title}
      description={children}
      actions={
        <Button variant="ghost" asChild>
          <Link href={back.href}>
            <ArrowLeftIcon /> {back.label}
          </Link>
        </Button>
      }
    />
  );
}
