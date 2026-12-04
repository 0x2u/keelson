import { CompassIcon } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";

export default function NotFound() {
  return (
    <EmptyState
      size="page"
      icon={<CompassIcon />}
      title="Nothing here"
      description="This page does not exist, or what it was about is gone (a project removed, a server deleted)."
      actions={
        <Button variant="primary" asChild>
          <Link href="/">Back to the overview</Link>
        </Button>
      }
    />
  );
}
