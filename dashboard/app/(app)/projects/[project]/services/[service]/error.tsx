"use client";

import { RouteError } from "@/components/kit/errors";

export default function ServiceError(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError {...props} back={{ href: "/projects", label: "Back to projects" }} />;
}
