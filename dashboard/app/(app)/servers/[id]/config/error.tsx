"use client";

import { useParams } from "next/navigation";
import { RouteError } from "@/components/kit/errors";
import { serverHref } from "@/lib/nav-core";

export default function ServerConfigError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { id } = useParams<{ id: string }>();
  return <RouteError error={error} reset={reset} back={{ href: serverHref(id), label: "Back to the server" }} />;
}
