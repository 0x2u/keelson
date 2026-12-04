"use client";

import { RouteError } from "@/components/kit/errors";

/** Replaces the tab's content; the header and its tabs stay. */
export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError {...props} back={{ href: "/projects", label: "Back to projects" }} />;
}
