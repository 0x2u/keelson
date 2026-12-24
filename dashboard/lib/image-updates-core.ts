import type { ImageUpdate, ImageUpdates, Op } from "@/contract/types";
import { everyText } from "@/lib/image-scan-core";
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

const RANK: readonly StatusView[] = [IMAGE_UPDATES.newer, IMAGE_UPDATES.rebuilt, IMAGE_UPDATES.failed, IMAGE_UPDATES.major];

/** The images there is something to say of: those to update first, then by name. */
export function listedUpdates(items: readonly ImageUpdate[]): { update: ImageUpdate; status: StatusView }[] {
  return items
    .flatMap((update) => {
      const status = updateStatus(update);
      return status ? [{ update, status }] : [];
    })
    .sort((a, b) => RANK.indexOf(a.status) - RANK.indexOf(b.status) || a.update.image.localeCompare(b.update.image));
}

/** What became of the images that are not listed, so that an absent one is never taken for an up-to-date one. */
export function unlistedSummary(items: readonly ImageUpdate[]): string {
  const rest = items.filter((u) => !updateStatus(u));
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
  return `What the registries have for the images that run here, asked ${everyText(u.every_seconds)}. Nothing is updated for you: deploy the newer tag, or the same one again to take its new build.`;
}

/** The edit of the server's file that turns the search on, or off. */
export function imageUpdatesOps(on: boolean): Op[] {
  return on ? [{ op: "set", path: ["platform", "image_updates", "every"], value: "24h" }] : [{ op: "delete", path: ["platform", "image_updates"] }];
}
