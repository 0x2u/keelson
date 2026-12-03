"use client";

import { RouteError } from "@/components/kit/errors";

/** Replaces only the tab's content: the layout above keeps the server's header. */
export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError {...props} back={{ href: "/servers", label: "Back to servers" }} />;
}
