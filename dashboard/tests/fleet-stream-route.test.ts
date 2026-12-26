import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FleetChange } from "@/lib/fleet-cache-core";
import { account } from "./fake-account";
import { project, snapshot } from "./fixtures";

let signedIn = true;
let projects: string[] | null = null;
let listener: ((change: FleetChange) => void) | undefined;
let unsubscribed = 0;
vi.mock("@/lib/session", () => ({ sessionAccount: async () => (signedIn ? account({ projects }) : null), sessionSignal: async (signal: AbortSignal) => signal }));
vi.mock("@/lib/fleet-cache", () => ({
  peekSnapshots: () => [snapshot(), snapshot({ server: { ...snapshot().server, id: "s2" }, projects: [project({ name: "blog" })] })],
  subscribeFleet: (l: (change: FleetChange) => void) => {
    listener = l;
    return () => void unsubscribed++;
  },
}));

const { GET } = await import("@/app/api/fleet/stream/route");

beforeEach(() => {
  signedIn = true;
  projects = null;
  listener = undefined;
  unsubscribed = 0;
});

async function read(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  return new TextDecoder().decode((await reader.read()).value);
}

describe("the fleet stream of the browser", () => {
  it("is for a signed-in browser only", async () => {
    signedIn = false;
    expect((await GET(new Request("http://dashboard/api/fleet/stream"))).status).toBe(401);
    expect(listener).toBeUndefined();
  });

  it("says ready when it opens, then what changed on which server, and lets go when the browser leaves", async () => {
    const abort = new AbortController();
    const res = await GET(new Request("http://dashboard/api/fleet/stream", { signal: abort.signal }));
    expect(res.headers.get("Content-Type")).toBe("text/event-stream");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    expect(await read(reader)).toBe("event: ready\ndata: {}\n\n");
    listener?.({ serverId: "s1", slices: ["services", "deployments"] });
    expect(await read(reader)).toBe('event: change\ndata: {"serverId":"s1","slices":["services","deployments"]}\n\n');
    abort.abort();
    expect(unsubscribed).toBe(1);
    await reader.cancel();
    expect(unsubscribed).toBe(1);
  });

  it("tells an account held to some projects about the servers that hold them, and no other", async () => {
    projects = ["blog"];
    const reader = ((await GET(new Request("http://dashboard/api/fleet/stream"))).body as ReadableStream<Uint8Array>).getReader();
    await read(reader);
    listener?.({ serverId: "s1", slices: ["services"] });
    listener?.({ serverId: "s2", slices: ["services"] });
    expect(await read(reader)).toContain('"serverId":"s2"');
    await reader.cancel();
  });
});
