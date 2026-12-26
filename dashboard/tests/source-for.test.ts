import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let snapshot: { projects: { name: string; source?: { provider?: string; repo?: string; dir?: string } }[] } | undefined;
const installation = vi.fn();
let personal: { token: string } | null = null;
const refreshed = vi.fn<(server: string, refresh: unknown) => Promise<void>>(async () => undefined);
vi.mock("@/lib/fleet-cache", () => ({ fleetSnapshot: async () => snapshot, refreshServer: refreshed }));
vi.mock("@/lib/github-app", () => ({ installationToken: installation }));
vi.mock("@/lib/integrations", () => ({ githubConnection: () => personal }));
const { sourceFor } = await import("@/lib/ops/source-for");

const SHA = "e".repeat(40);
const ref = { project: "shop", service: "web", env: "production" };

beforeEach(() => {
  snapshot = { projects: [{ name: "shop", source: { repo: "acme/shop" } }] };
  installation.mockReset();
  installation.mockRejectedValue(new Error("no App"));
  personal = null;
});

describe("the source of a commit", () => {
  it("is the installation token's archive when the App reaches the repository", async () => {
    installation.mockResolvedValue("ghs_app");
    expect(await sourceFor("s1")(ref, SHA)).toEqual({ url: `https://api.github.com/repos/acme/shop/tarball/${SHA}`, token: "ghs_app" });
  });

  it("is the personal token's archive when the App does not reach it", async () => {
    personal = { token: "ghp_personal" };
    expect(await sourceFor("s1")(ref, SHA)).toEqual({ url: `https://api.github.com/repos/acme/shop/tarball/${SHA}`, token: "ghp_personal" });
  });

  it("is the public archive, with no token, when no GitHub credential reaches the repository", async () => {
    const source = await sourceFor("s1")(ref, SHA);
    expect(source).toEqual({ url: `https://codeload.github.com/acme/shop/tar.gz/${SHA}`, public: true });
    expect(source).not.toHaveProperty("token");
  });

  it("reads the server again for a project the snapshot does not have yet: one that was just created", async () => {
    snapshot = { projects: [] };
    refreshed.mockImplementationOnce(async () => {
      snapshot = { projects: [{ name: "shop", source: { repo: "acme/shop" } }] };
    });
    expect(await sourceFor("s1")(ref, SHA)).toMatchObject({ public: true });
    expect(refreshed).toHaveBeenCalledWith("s1", [{ kind: "project", project: "shop" }]);
  });

  it("is nothing for a project that names no GitHub repository, so the agent decides", async () => {
    snapshot = { projects: [{ name: "shop", source: { dir: "/srv/shop" } }] };
    expect(await sourceFor("s1")(ref, SHA)).toBeUndefined();
    snapshot = { projects: [{ name: "shop", source: { provider: "gitlab", repo: "acme/shop" } }] };
    expect(await sourceFor("s1")(ref, SHA)).toBeUndefined();
    snapshot = undefined;
    expect(await sourceFor("s1")(ref, SHA)).toBeUndefined();
  });
});
