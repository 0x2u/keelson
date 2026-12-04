"use client";

import { useParams } from "next/navigation";
import { RouteError } from "@/components/kit/errors";
import { jobsHref } from "@/lib/job-view-core";

export default function JobError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { id } = useParams<{ id: string }>();
  return <RouteError error={error} reset={reset} back={{ href: jobsHref(id), label: "Jobs" }} />;
}
