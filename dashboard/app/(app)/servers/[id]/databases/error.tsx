"use client";

import { useParams } from "next/navigation";
import { RouteError } from "@/components/kit/errors";
import { serverHref } from "@/lib/nav-core";

export default function DatabasesError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { id } = useParams<{ id: string }>();
  return <RouteError error={error} reset={reset} back={{ href: serverHref(id), label: "The server" }} />;
}
