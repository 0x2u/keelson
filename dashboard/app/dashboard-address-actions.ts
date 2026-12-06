"use server";

import { addressState, machineAddress, resolveName, writeAddressRequest } from "@/lib/dashboard-address";
import { checkAddressRequest, dnsVerdict, type AddressPayload } from "@/lib/dashboard-address-core";
import { audit } from "@/lib/auth/store";
import { publicUrl } from "@/lib/env";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import { changeAddress } from "@/lib/step-up-core";

// Settings, Address: move the dashboard to a domain of the operator's own. The dashboard checks the name and that its DNS record
// reaches this machine, then writes a request into the directory it shares with the host, whose unit does the switch and goes back
// when the new name does not answer (lib/address-core.ts). It changes the address every browser, server and webhook uses.

export type ChangeAddressResult = { ok: true; domain: string; requestedAt: number } | { ok: false; error: string };

export async function changeAddressAction(typed: string): Promise<ChangeAddressResult> {
  await requireSession();
  const requestedAt = Date.now();
  const current = publicUrl()?.hostname ?? null;
  const verdict = checkAddressRequest({ typed: String(typed), current, payload: addressState(requestedAt), now: requestedAt });
  if (!verdict.ok) return verdict;
  const locked = await stepUpError(changeAddress(verdict.domain), `moving the dashboard to ${verdict.domain}`);
  if (locked) return { ok: false, error: locked };
  // The name must reach this machine or no certificate can be issued: say so before anything changes. The host waits for the new name
  // to answer and goes back to the old one when it does not, so a record this check cannot compare (the address is not known) is left to it.
  const dns = dnsVerdict(verdict.domain, await resolveName(verdict.domain), machineAddress());
  if (!dns.ok) return dns;
  try {
    writeAddressRequest(verdict.domain, new Date(requestedAt));
  } catch {
    return { ok: false, error: "Could not write the request: the folder shared with the host is not writable. Run the install command of Keelson again, as root, on this machine." };
  }
  audit("address_change_requested", `${current ?? "this machine"} -> ${verdict.domain}`, (await clientInfo()).ip);
  return { ok: true, domain: verdict.domain, requestedAt };
}

/** What the host says about the change. Reads only. */
export async function addressProgressAction(): Promise<AddressPayload> {
  await requireSession();
  return addressState();
}
