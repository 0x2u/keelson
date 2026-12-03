"use client";

import { RouteError } from "@/components/kit/errors";

export default function SettingsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError error={error} reset={reset} back={{ href: "/settings", label: "Settings" }} />;
}
