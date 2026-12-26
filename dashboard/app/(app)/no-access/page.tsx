import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { ICONS } from "@/components/ui/icons";
import { PageBody, PageHeader } from "@/components/ui/page";
import { ANY_PROJECT, ROLE_LABELS } from "@/lib/accounts-core";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Not available" };

export default async function NoAccessPage() {
  const account = await requireSession({ role: "read", project: ANY_PROJECT });
  return (
    <>
      <PageHeader title="Not available to your account" />
      <PageBody>
        <EmptyState
          size="page"
          icon={<ICONS.settings />}
          title={account.projects === null ? `A ${ROLE_LABELS[account.role].toLowerCase()} cannot open this` : "This is not about your projects"}
          description="Ask an admin of this dashboard if you need it."
          actions={
            <Button asChild variant="primary">
              <Link href="/projects">Projects</Link>
            </Button>
          }
        />
      </PageBody>
    </>
  );
}
