import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, it, vi } from "vitest";

const dir = mkdtempSync(path.join(tmpdir(), "keelson-connections-servers-"));
process.env.KEELSON_DASHBOARD_DATA_DIR = dir;

vi.mock("@/lib/session", () => ({ clientInfo: async () => ({ ip: "127.0.0.1" }) }));
vi.mock("@/lib/capabilities", () => ({ loadCapabilities: async () => null }));
vi.mock("@/lib/fleet-cache", () => ({ fleetSnapshots: async () => [] }));

const servers = await import("@/lib/servers");
const { libraryContext, loadConnectionsPage } = await import("@/lib/connections");

afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("offers a connection to every server that runs services, however it is reached, and not to a build machine", async () => {
  const keys = { token: "t".repeat(40), deploySecret: "d".repeat(40) };
  servers.createServer({ name: "direct", url: "https://a.example.com", ...keys });
  servers.createRelayServer({ name: "relayed", credentialHash: "a".repeat(64), serves: true, ...keys });
  servers.createRelayServer({ name: "laptop", credentialHash: "b".repeat(64), serves: false, ...keys });

  const names = (list: readonly { name: string }[]) => list.map((s) => s.name).sort();
  expect(names((await loadConnectionsPage()).servers)).toEqual(["direct", "relayed"]);
  expect(names((await libraryContext()).servers)).toEqual(["direct", "relayed"]);
});
