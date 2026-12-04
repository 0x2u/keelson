import { describe, expect, it } from "vitest";
import {
  BUILD_TIMEOUT_MS,
  FAILURE_SHOWN_MS,
  HANDOFF_MAX_AGE_MS,
  builderRefusal,
  canCancel,
  failureText,
  isChecksum,
  isHandoff,
  isInFlight,
  judgeBuild,
  messageOf,
  noticeOf,
  overdue,
  toView,
  type BuilderCheck,
  type HandoffRow,
} from "@/lib/handoff-core";
import { handoffToast } from "@/lib/toast-core";
import { MIN, NOW } from "./fixtures";

const SHA = "a".repeat(40);

const row = (over: Partial<HandoffRow> = {}): HandoffRow => ({
  id: "h-0123456789ab",
  createdAt: NOW - 3 * MIN,
  updatedAt: NOW - MIN,
  servingServerId: "s1",
  servingServerName: "vps-1",
  builderServerId: "b1",
  builderServerName: "humand",
  project: "shop",
  service: "web",
  env: "production",
  sha: SHA,
  branch: "main",
  committedAt: null,
  trigger: "push",
  actor: "github-webhook",
  requestKey: null,
  builderDeploymentId: "d-9",
  servingDeploymentId: null,
  version: null,
  status: "building",
  error: null,
  ...over,
});

const check = (over: Partial<BuilderCheck> = {}): BuilderCheck => ({
  name: "humand",
  servingName: "vps-1",
  registered: true,
  isServing: false,
  unreadable: false,
  canDeploy: true,
  reach: "up",
  readOnly: false,
  buildSlots: 1,
  ...over,
});

describe("the states of a handoff", () => {
  it("is in flight until it is done, failed or cancelled", () => {
    expect(["building", "transferring", "deploying"].every((s) => isInFlight(s as never))).toBe(true);
    expect(["done", "failed", "cancelled"].some((s) => isInFlight(s as never))).toBe(false);
  });

  it("can be cancelled only before the serving server was asked to deploy", () => {
    expect(canCancel("building")).toBe(true);
    expect(canCancel("transferring")).toBe(true);
    expect(canCancel("deploying")).toBe(false);
    expect(canCancel("done")).toBe(false);
  });

  it("says where it is without claiming more than happened", () => {
    expect(messageOf(row())).toBe("Building web on humand; vps-1 is not touched until the image is ready");
    expect(messageOf(row({ status: "transferring" }))).toBe("Sending the image of web from humand to vps-1");
    expect(messageOf(row({ status: "done" }))).toBe("Built on humand; vps-1 is deploying web");
    expect(messageOf(row({ status: "cancelled" }))).toBe("Cancelled: vps-1 is untouched");
    expect(messageOf(row({ status: "failed", error: "boom" }))).toBe("boom");
  });
});

describe("the view of a handoff", () => {
  it("is tagged so that an operation's answer tells it from a deployment, and omits what is not there yet", () => {
    const view = toView(row());
    expect(isHandoff(view)).toBe(true);
    expect(isHandoff({ id: "d-1", status: "running" })).toBe(false);
    expect(view).toMatchObject({ kind: "handoff", id: "h-0123456789ab", status: "building", ref: "shop/web@production", sha: SHA, branch: "main", serving: { id: "s1", name: "vps-1" }, builder: { id: "b1", name: "humand", deployment_id: "d-9" } });
    expect(view.serving).not.toHaveProperty("deployment_id");
    expect(view).not.toHaveProperty("version");
    expect(view).not.toHaveProperty("error");
    expect(view.created_at).toBe(new Date(NOW - 3 * MIN).toISOString());
  });

  it("carries the image, the serving deployment and the error once they exist", () => {
    const view = toView(row({ status: "done", version: "keelson-local/web:abc", servingDeploymentId: "d-77" }));
    expect(view).toMatchObject({ version: "keelson-local/web:abc", serving: { deployment_id: "d-77" } });
  });
});

describe("failures", () => {
  it("end with what still serves", () => {
    expect(failureText(row(), "The build failed on humand: out of memory")).toBe("The build failed on humand: out of memory. vps-1 was not touched: web serves what it served before.");
    expect(failureText(row(), "The build failed.  ", "v2")).toBe("The build failed. vps-1 still serves v2 for web in production.");
  });
});

describe("the builder", () => {
  it("is usable when it is registered, is another server, has a deploy secret, answers and can build", () => {
    expect(builderRefusal(check())).toBeUndefined();
  });

  it.each([
    ["is not registered", { registered: false }, "conflict", /no server named humand is registered/],
    ["is the server that serves", { isServing: true }, "conflict", /build\.on must name another server/],
    ["has credentials that cannot be read", { unreadable: true }, "conflict", /cannot be read/],
    ["has no deploy secret", { canDeploy: false }, "conflict", /no deploy secret/],
    ["does not answer", { reach: "down", reachError: "connection refused" }, "unavailable", /does not answer \(connection refused\)/],
    ["has not loaded yet", { reach: "loading" }, "unavailable", /does not answer/],
    ["is read-only", { readOnly: true }, "conflict", /read-only/],
    ["has an engine that does not answer", { engineError: "docker: down" }, "conflict", /engine of humand does not answer \(docker: down\)/],
    ["runs no builds", { buildSlots: 0 }, "conflict", /run no builds/],
  ] as const)("refuses a builder that %s, and says the serving server is untouched", (_name, over, code, message) => {
    const refusal = builderRefusal(check(over as Partial<BuilderCheck>));
    expect(refusal?.code).toBe(code);
    expect(refusal?.message).toMatch(message);
    expect(refusal?.message).toContain("vps-1 is untouched: it still serves what it served before.");
  });
});

describe("what the builder's deployment says", () => {
  it("waits while it is pending or running", () => {
    expect(judgeBuild(row(), { status: "pending" })).toEqual({ next: "wait" });
    expect(judgeBuild(row(), { status: "running" })).toEqual({ next: "wait" });
  });

  it("goes on with the image reference when it succeeded, and fails when it succeeded without one", () => {
    expect(judgeBuild(row(), { status: "succeeded", version: "keelson-local/web:abc" })).toEqual({ next: "transfer", version: "keelson-local/web:abc" });
    expect(judgeBuild(row(), { status: "succeeded" })).toMatchObject({ next: "fail", reason: expect.stringContaining("without naming an image") });
  });

  it("fails with the builder's own error otherwise", () => {
    expect(judgeBuild(row(), { status: "failed", error: "npm run build exited 1" })).toEqual({ next: "fail", reason: "The build failed on humand: npm run build exited 1" });
    expect(judgeBuild(row(), { status: "cancelled" })).toEqual({ next: "fail", reason: "The build on humand was cancelled" });
    expect(judgeBuild(row(), { status: "blocked", error: "a secret is missing" })).toEqual({ next: "fail", reason: "The build on humand is blocked: a secret is missing" });
    expect(judgeBuild(row(), { status: "rolled_back" })).toMatchObject({ next: "fail" });
  });
});

describe("how long a handoff may take", () => {
  it("gives up on a build after the build bound, and on anything after the overall bound", () => {
    expect(overdue(row({ createdAt: NOW - BUILD_TIMEOUT_MS + MIN }), NOW)).toBeUndefined();
    expect(overdue(row({ createdAt: NOW - BUILD_TIMEOUT_MS - MIN }), NOW)).toMatch(/did not finish within 2 hours/);
    // A handoff that is past the build and still going is held by the overall bound only.
    expect(overdue(row({ status: "transferring", createdAt: NOW - BUILD_TIMEOUT_MS - MIN }), NOW)).toBeUndefined();
    expect(overdue(row({ status: "deploying", createdAt: NOW - HANDOFF_MAX_AGE_MS - MIN }), NOW)).toMatch(/more than 3 hours/);
  });
});

describe("the checksum of an export", () => {
  it("is 64 lowercase hexadecimal characters", () => {
    expect(isChecksum("a".repeat(64))).toBe(true);
    expect(isChecksum(null)).toBe(false);
    expect(isChecksum("A".repeat(64))).toBe(false);
    expect(isChecksum("a".repeat(63))).toBe(false);
  });
});

describe("the notice on the service page", () => {
  it("says nothing when there is no handoff, or when it is over and not a failure", () => {
    expect(noticeOf(undefined, NOW)).toBeUndefined();
    expect(noticeOf(row({ status: "done" }), NOW)).toBeUndefined();
    expect(noticeOf(row({ status: "cancelled" }), NOW)).toBeUndefined();
  });

  it("says a build is going, since when, and links to the builder's deployment on the builder", () => {
    const notice = noticeOf(row(), NOW);
    expect(notice).toMatchObject({ tone: "info", title: "Building on humand", cancelable: true, link: { label: "View the build on humand", href: "/deployments/d-9?server=b1" } });
    expect(notice?.text).toContain("3 min");
    expect(notice?.text).toContain("vps-1 keeps serving what it serves");
  });

  it("follows the image across, and cannot be cancelled once the serving server is asked", () => {
    expect(noticeOf(row({ status: "transferring" }), NOW)).toMatchObject({ tone: "info", title: "Sending the image", cancelable: true });
    expect(noticeOf(row({ status: "deploying" }), NOW)).toMatchObject({ tone: "info", title: "Starting the deployment", cancelable: false });
  });

  it("shows a failure with its error for a day, and not after", () => {
    const failed = row({ status: "failed", error: "The build failed on humand: boom. vps-1 was not touched.", updatedAt: NOW - FAILURE_SHOWN_MS + MIN });
    expect(noticeOf(failed, NOW)).toMatchObject({ tone: "danger", title: "The build of aaaaaaa was not deployed", text: failed.error, cancelable: false });
    expect(noticeOf({ ...failed, updatedAt: NOW - FAILURE_SHOWN_MS - MIN }, NOW)).toBeUndefined();
  });
});

describe("the toast after a commit was handed to a builder", () => {
  it("says a build started, and links to the builder's deployment, not to a deployment of the serving server", () => {
    const toast = handoffToast(toView(row()));
    expect(toast.title).toBe("Building aaaaaaa on humand");
    expect(toast.description).toBe("vps-1 keeps serving what it serves until the image is ready");
    expect(toast.action).toEqual({ label: "View build", href: "/deployments/d-9?server=b1" });
  });
});
