import "server-only";
import { audit } from "@/lib/auth/store";
import { clientInfo } from "@/lib/session";

/** Writes a security-relevant event of this request to the audit log: who is signed in, and from where. Never put a secret in `detail`. */
export async function record(event: string, detail?: string): Promise<void> {
  const { ip, actor } = await clientInfo();
  audit(event, detail, ip, actor);
}
