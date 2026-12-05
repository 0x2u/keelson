import "server-only";
import { CONNECT_REQUEST_FILE, CONNECT_STATUS_FILE, buildConnectRequest, connectPayload, parseConnectMarker, type ConnectPayload } from "@/lib/connect-machine-core";
import { readText, writeRunFile } from "@/lib/updater";
import { MARKER_FILE } from "@/lib/updater-core";

// The shared directory with the host, for "Use this machine" (see lib/connect-machine-core.ts). Independent of the update check
// setting: that one is about looking for releases, this one is about installing an agent on the machine the dashboard runs on.

/** The host side can install the agent here: updater.json says its connect unit is on. */
export function connectAvailable(): boolean {
  return parseConnectMarker(readText(MARKER_FILE));
}

/** What the host says about it: availability, its status, and whether a request waits. */
export function connectState(now: number = Date.now()): ConnectPayload {
  return connectPayload({ available: connectAvailable(), statusText: readText(CONNECT_STATUS_FILE), requestText: readText(CONNECT_REQUEST_FILE), now });
}

/** Writes the request the host reads: the single-use code, nothing else the host would use (see `writeRunFile`). */
export function writeConnectRequest(code: string, now: Date): void {
  writeRunFile(CONNECT_REQUEST_FILE, buildConnectRequest(code, now));
}
