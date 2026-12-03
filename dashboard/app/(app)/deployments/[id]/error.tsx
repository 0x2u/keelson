"use client";

import { RouteError } from "@/components/kit/errors";

export default function DeploymentError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} back={{ href: "/activity?kind=deployment", label: "Deployments" }} />;
}
