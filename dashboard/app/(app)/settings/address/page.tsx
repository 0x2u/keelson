import type { Metadata } from "next";
import { AddressPanel } from "@/components/settings/AddressPanel";
import { PageBody, PageHeader } from "@/components/ui/page";
import { addressAvailable, addressState, machineAddress } from "@/lib/dashboard-address";
import { addressBusy, addressKind } from "@/lib/dashboard-address-core";
import { publicUrl } from "@/lib/env";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Address" };
export const dynamic = "force-dynamic";

export default async function AddressSettingsPage() {
  await requireSession();
  const now = Date.now(); // eslint-disable-line react-hooks/purity -- a server component renders once per request
  const url = publicUrl();
  const payload = addressState(now);
  // A change that is going when the page opens (a reload, a second tab, the new address after the switch) is followed, not offered again.
  const resume =
    addressBusy(payload, now) && payload.status !== null
      ? { to: payload.status.to, requestedAt: payload.requestedAt ?? payload.status.startedAt, payload }
      : null;
  return (
    <>
      <PageHeader title="Address" description="The address this dashboard, and the services you create with no domain of their own, are served at." />
      <PageBody>
        <AddressPanel current={url?.hostname ?? null} kind={addressKind(url?.href ?? null)} ip={machineAddress()} available={addressAvailable()} resume={resume} />
      </PageBody>
    </>
  );
}
