import "server-only";
import { resolve4, resolve6 } from "node:dns/promises";
import { ADDRESS_REQUEST_FILE, ADDRESS_STATUS_FILE, addressPayload, buildAddressRequest, generatedBase, parseAddressMarker, type AddressPayload } from "@/lib/dashboard-address-core";
import { publicUrl } from "@/lib/env";
import { readText, writeRunFile } from "@/lib/updater";
import { MARKER_FILE } from "@/lib/updater-core";

// The shared directory with the host, for Settings, Address (see lib/address-core.ts).

/** The host side can change the address: updater.json says its address unit is on. */
export function addressAvailable(): boolean {
  return parseAddressMarker(readText(MARKER_FILE));
}

/** What the host says about it: availability, its status, and whether a request waits. */
export function addressState(now: number = Date.now()): AddressPayload {
  return addressPayload({ available: addressAvailable(), statusText: readText(ADDRESS_STATUS_FILE), requestText: readText(ADDRESS_REQUEST_FILE), now });
}

/** Writes the request the host reads: the name, nothing else the host would use (see `writeRunFile`). */
export function writeAddressRequest(domain: string, now: Date): void {
  writeRunFile(ADDRESS_REQUEST_FILE, buildAddressRequest(domain, now));
}

/** The address of this machine when the dashboard is served at its generated name (the IP is in the name); null otherwise. */
export function machineAddress(): string | null {
  return generatedBase(publicUrl()?.hostname)?.ip ?? null;
}

/** What a name resolves to (IPv4 and IPv6); empty when it does not resolve. */
export async function resolveName(name: string): Promise<string[]> {
  const [v4, v6] = await Promise.all([resolve4(name).catch(() => [] as string[]), resolve6(name).catch(() => [] as string[])]);
  return [...v4, ...v6];
}
