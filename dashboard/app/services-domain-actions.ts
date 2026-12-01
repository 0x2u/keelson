"use server";

import { revalidatePath } from "next/cache";
import { audit } from "@/lib/auth/store";
import { normalizeServicesDomain } from "@/lib/server-input";
import { getServer, setServicesDomain } from "@/lib/servers";
import { clientInfo, requireSession } from "@/lib/session";
import { stepUpError } from "@/lib/step-up";
import { publicAddress } from "@/lib/step-up-core";

export interface ServicesDomainState {
  error?: string;
  /** The domain that was saved (null: it was cleared); absent until a save succeeded. */
  saved?: string | null;
}

/**
 * Sets the domain a server's new projects get a host name under (`<project>.<domain>`), or clears it with an empty text. It is
 * only a default the *New project* form fills in: nothing is created at DNS or on the agent from here. A new domain decides which
 * names new projects publish under, so changing it asks for the unlock like the public address does; clearing it does not.
 */
export async function saveServicesDomainAction(serverId: string, _prev: ServicesDomainState, form: FormData): Promise<ServicesDomainState> {
  await requireSession();
  const server = getServer(serverId);
  if (!server) return { error: "Unknown server." };
  const typed = form.get("servicesDomain");
  const domain = normalizeServicesDomain(typeof typed === "string" ? typed : "");
  if (domain === undefined) return { error: "A domain name such as services.example.com, without https:// or a path, or leave it empty." };
  if (domain !== null && domain !== server.servicesDomain) {
    const locked = await stepUpError(publicAddress(), `services domain of ${server.name}`);
    if (locked) return { error: locked };
  }
  setServicesDomain(serverId, domain);
  await audit("services_domain_set", `${server.name}: ${domain ?? "none"}`, (await clientInfo()).ip);
  revalidatePath(`/servers/${serverId}`, "layout");
  revalidatePath("/projects/new");
  return { saved: domain };
}
