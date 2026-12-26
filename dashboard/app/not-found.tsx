import Link from "next/link";
import { KeelsonMark } from "@/components/ui/brand";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main id="main" className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <KeelsonMark className="size-8" />
      <div>
        <p className="font-mono text-sm text-faint">404</p>
        <h1 className="mt-1 text-2xl font-semibold">Nothing here</h1>
        <p className="mt-2 text-sm text-muted">This page does not exist.</p>
      </div>
      <Button variant="primary" asChild>
        <Link href="/">Go to the dashboard</Link>
      </Button>
    </main>
  );
}
