"use client";

import { useParams } from "next/navigation";
import { RouteError } from "@/components/kit/errors";
import { databasesHref } from "@/lib/database-view-core";

export default function DatabaseError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { id } = useParams<{ id: string }>();
  return <RouteError error={error} reset={reset} back={{ href: databasesHref(id), label: "Databases" }} />;
}
