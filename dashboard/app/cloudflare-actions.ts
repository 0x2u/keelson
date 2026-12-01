"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/auth/store";
import { confirmPassword } from "@/lib/auth/confirm";
import { listZones, verifyToken } from "@/lib/cloudflare";
import { CloudflareError } from "@/lib/cloudflare-core";
import { removeCloudflare, saveCloudflare } from "@/lib/integrations";
import { clientInfo, requireSession } from "@/lib/session";

// The Cloudflare token as a connection of the dashboard's scope (`cloudflare/default`, lib/integrations.ts): the DNS records
// of a route's hosts are written with it, from the dashboard, never from a server.

export interface CloudflareState {
  error?: string;
  ok?: boolean;
}

const TOKEN_MAX = 255;

/**
 * Connects (or replaces) the Cloudflare token: after the password again, and only once Cloudflare has accepted the token and
 * shown that it can list zones. The token is write-only: it is never returned, shown, audited or logged.
 */
export async function connectCloudflareAction(_prev: CloudflareState, form: FormData): Promise<CloudflareState> {
  await requireSession();
  const rejected = await confirmPassword(form);
  if (rejected) return { error: rejected };
  const raw = form.get("token");
  const token = typeof raw === "string" ? raw.trim() : "";
  if (token === "") return { error: "Paste the API token." };
  if (token.length > TOKEN_MAX || /\s/.test(token)) return { error: "That does not look like a Cloudflare API token." };
  let zones: number;
  let info;
  try {
    info = await verifyToken(token);
    zones = (await listZones(token)).zones.length;
  } catch (err) {
    return { error: err instanceof CloudflareError ? err.message : "Something went wrong asking Cloudflare. Try again." };
  }
  if (zones === 0) return { error: "The token is valid but sees no zone: give it Zone → Zone → Read and Zone → DNS → Edit on the domains you use." };
  saveCloudflare(token, { tokenId: info.id, expiresOn: info.expiresOn });
  audit("cloudflare_connected", `${zones} zone(s)${info.id ? `, token ${info.id}` : ""}`, (await clientInfo()).ip);
  revalidatePath("/", "layout");
  return { ok: true };
}

/** Removes the stored token (after the password again). The DNS records it created stay where they are. */
export async function disconnectCloudflareAction(_prev: CloudflareState, form: FormData): Promise<CloudflareState> {
  await requireSession();
  const rejected = await confirmPassword(form);
  if (rejected) return { error: rejected };
  removeCloudflare();
  audit("cloudflare_disconnected", undefined, (await clientInfo()).ip);
  revalidatePath("/", "layout");
  return { ok: true };
}
