"use client";

import { RouteError } from "@/components/kit/errors";

export default function NewProjectError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} back={{ href: "/projects", label: "Projects" }} />;
}
