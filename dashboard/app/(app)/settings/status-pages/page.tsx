import type { Metadata } from "next";
import { headers } from "next/headers";
import { StatusPagesSection } from "@/components/settings/StatusPagesSection";
import { Callout } from "@/components/ui/feedback";
import { PageBody, PageHeader } from "@/components/ui/page";
import { allowedIpsSpec, publicUrl, secureCookies, trustProxy } from "@/lib/env";
import { fleetSnapshots } from "@/lib/fleet-cache";
import { dashboardOrigin } from "@/lib/github-webhook-core";
import { requireSession } from "@/lib/session";
import { publishable } from "@/lib/status-page-choices-core";
import { listStatusPages } from "@/lib/status-pages";

export const metadata: Metadata = { title: "Status pages" };
export const dynamic = "force-dynamic";

export default async function StatusPagesPage() {
  await requireSession();
  const h = await headers();
  const origin = dashboardOrigin({ publicUrl: publicUrl(), host: h.get("host"), forwardedHost: h.get("x-forwarded-host"), forwardedProto: h.get("x-forwarded-proto"), trustProxy: trustProxy(), secure: secureCookies() });
  return (
    <>
      <PageHeader title="Status pages" description="A public page that says whether your services are up, their last 30 days and their incidents. Visitors see the names you give, never a server, a project or a version." />
      <PageBody>
        {allowedIpsSpec() !== null && (
          <Callout tone="warning" title="Only allowed addresses reach these pages">
            KEELSON_ALLOWED_IPS closes the whole dashboard to other addresses, status pages included.
          </Callout>
        )}
        <StatusPagesSection pages={listStatusPages()} services={publishable(await fleetSnapshots())} origin={origin ?? ""} />
      </PageBody>
    </>
  );
}
