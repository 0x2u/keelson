import type { ImagePolicy, ImageUpdate, ImageUpdates, Op } from "@/contract/types";
import { everyText } from "@/lib/image-scan-core";
import { IMAGE_POLICIES } from "@/lib/stage-edit-core";
import { IMAGE_UPDATES, type StatusView } from "@/lib/status-core";

// The updates the images of a server have in their registries. Pure: the page reads the agent, this decides what it says.

/** What an image is offered, the least risky first; undefined when there is nothing to say of it. */
export function updateStatus(u: ImageUpdate): StatusView | undefined {
  if (u.untracked) return undefined;
  if (u.newer) return IMAGE_UPDATES.newer;
  if (u.rebuilt) return IMAGE_UPDATES.rebuilt;
  if (u.error) return IMAGE_UPDATES.failed;
  return u.major ? IMAGE_UPDATES.major : undefined;
}

const RANK: readonly StatusView[] = [IMAGE_UPDATES.newer, IMAGE_UPDATES.rebuilt, IMAGE_UPDATES.failed, IMAGE_UPDATES.major, IMAGE_UPDATES.current, IMAGE_UPDATES.unknown];

/** The services of an image that take its updates by themselves. */
export const policiesOf = (u: ImageUpdate): ImagePolicy[] => (u.policies ?? []).filter((p) => p.policy !== undefined);

/** Those that could, and do not. */
export const offeredPolicies = (u: ImageUpdate): ImagePolicy[] => (u.policies ?? []).filter((p) => p.policy === undefined);

/** The image is that of the PostgreSQL or the MySQL Keelson runs, which is updated on the Databases page. */
export const runsManagedDatabases = (u: ImageUpdate): boolean => u.used_by.some((c) => c.container === "keelson-postgres" || c.container === "keelson-mysql");

/** A row of the table: an image with something to say of it, or one a service takes by itself. */
function rowStatus(u: ImageUpdate): StatusView | undefined {
  const status = updateStatus(u);
  if (status || policiesOf(u).length === 0) return status;
  return u.untracked || !u.checked_at ? IMAGE_UPDATES.unknown : IMAGE_UPDATES.current;
}

/** The images there is something to say of: those to update first, then by name. */
export function listedUpdates(items: readonly ImageUpdate[]): { update: ImageUpdate; status: StatusView }[] {
  return items
    .flatMap((update) => {
      const status = rowStatus(update);
      return status ? [{ update, status }] : [];
    })
    .sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || a.update.image.localeCompare(b.update.image));
}

/** What became of the images that are not listed, so that an absent one is never taken for an up-to-date one. */
export function unlistedSummary(items: readonly ImageUpdate[]): string {
  const rest = items.filter((u) => !rowStatus(u));
  const waiting = rest.filter((u) => !u.untracked && !u.checked_at).length;
  const local = rest.filter((u) => u.untracked === "unlisted").length;
  const pinned = rest.filter((u) => u.untracked === "pinned").length;
  const current = rest.length - waiting - local - pinned;
  return [
    current > 0 && `${current} up to date`,
    waiting > 0 && `${waiting} not checked yet`,
    pinned > 0 && `${pinned} run by digest, which no update moves`,
    local > 0 && `${local} that no registry shows (built here, or private)`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Under the title: how often, and how to take an update. */
export function updatesDescription(u: ImageUpdates): string {
  return `What the registries have for the images that run here, asked ${everyText(u.every_seconds)}. A service changes by itself only if it says so; otherwise deploy the newer tag, or the same one again to take its new build.`;
}

const TAKES: Record<string, string> = { digest: "takes new builds", patch: "takes patches", minor: "takes minor versions" };

/** A version a policy speaks of, shortly: its tag, or that it is a new build of the tag the image runs under. */
function shortVersion(version: string, image: string): string {
  const [name = "", digest] = version.split("@");
  const tag = (ref: string) => (ref.lastIndexOf(":") > ref.lastIndexOf("/") ? ref.slice(ref.lastIndexOf(":") + 1) : "");
  if (!digest) return version;
  return tag(name) === tag(image.split("@")[0] ?? "") ? "the new build" : tag(name);
}

/** What a policy does next with its image, or why it does nothing; the moment it names is `p.at`. */
function nextStep(p: ImagePolicy, image: string): string {
  const v = p.version ? shortVersion(p.version, image) : "";
  switch (p.status) {
    case "due":
      return `${v} within a minute`;
    case "scheduled":
      return `${v} when its window opens`;
    case "young":
      return `${v} once it is old enough`;
    case "retry":
      return `${v} could not be fetched or checked, tried again`;
    case "queued":
      return `${v} after the update that runs now`;
    case "updating":
      return `updating to ${v}`;
    case "approval":
      return "a deployment waits for an approval";
    case "busy":
      return "waiting: the service is being changed";
    case "failed":
      return `${v} failed and is not tried again`;
    case "held":
      return `${v} is not taken: it was gone back from`;
    case "beyond":
      return `${v} is further than it goes`;
    case "stopped":
      return "left alone while it does not run";
    case "not_deployed":
      return "starts after the first deployment";
    case "pinned":
      return "left alone: not deployed by a tag of the file's image";
    case "unchecked":
      return "waiting for the registry";
    case "current":
      return "up to date";
    default:
      return p.status ?? "";
  }
}

/** A service of an image, as the table names it. */
export const policyService = (p: ImagePolicy): string => `${p.project}/${p.service}${p.env === "production" ? "" : ` (${p.env})`}`;

/** The one line of a policy, after the service's name. */
export function policyText(p: ImagePolicy, image: string): string {
  return `${TAKES[p.policy ?? ""] ?? "updates itself"}: ${nextStep(p, image)}`;
}

/** The edit of a project's file that has a service take the updates of its image; null for a policy there is not. */
export function imagePolicyOps(service: string, policy: string): Op[] | null {
  return IMAGE_POLICIES.some((p) => p.value === policy) ? [{ op: "set", path: ["services", service, "on", "image_update", "policy"], value: policy }] : null;
}

/** The edit of the server's file that turns the search on, or off. */
export function imageUpdatesOps(on: boolean): Op[] {
  return on ? [{ op: "set", path: ["platform", "image_updates", "every"], value: "24h" }] : [{ op: "delete", path: ["platform", "image_updates"] }];
}
