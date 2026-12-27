import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LogLine } from "@/contract/types";
import { account } from "./fake-account";
import { project, service, snapshot } from "./fixtures";

let signedIn = true;
let projects: string[] | null = null;
let fleet = [snapshot()];
const followed = new Map<string, (line: LogLine) => void>();
vi.mock("@/lib/session", () => ({ sessionAccount: async () => (signedIn ? account({ projects }) : null), sessionSignal: async (signal: AbortSignal) => signal }));
vi.mock("@/lib/fleet-cache", () => ({ peekSnapshots: () => fleet }));
vi.mock("@/lib/log-hub", () => ({
  logHub: () => ({
    follow: (server: string, ref: string, listener: (line: LogLine) => void) => {
      followed.set(`${server} ${ref}`, listener);
      return () => void followed.delete(`${server} ${ref}`);
    },
  }),
}));

const { GET } = await import("@/app/api/logs/route");

const on = (id: string, name: string) => snapshot({ server: { ...snapshot().server, id }, projects: [project({ name, services: [service({ project: name, service: "web", env: "production", kind: "container", state: "live", version: "v1" })] })] });

beforeEach(() => {
  signedIn = true;
  projects = null;
  fleet = [on("s1", "shop"), on("s2", "blog")];
  followed.clear();
});

describe("the logs of every service as one", () => {
  it("are for a signed-in browser only", async () => {
    signedIn = false;
    expect((await GET(new Request("http://dashboard/api/logs"))).status).toBe(401);
    expect(followed.size).toBe(0);
  });

  it("say which service wrote each line, and are let go when the browser leaves", async () => {
    const reader = ((await GET(new Request("http://dashboard/api/logs"))).body as ReadableStream<Uint8Array>).getReader();
    expect([...followed.keys()]).toEqual(["s1 shop/web@production", "s2 blog/web@production"]);
    followed.get("s2 blog/web@production")!({ time: "2026-01-01T00:00:00Z", stream: "stdout", line: "hello" });
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('event: log\ndata: {"time":"2026-01-01T00:00:00Z","stream":"stdout","line":"hello","source":"blog/web"}\n\n');
    await reader.cancel();
    expect(followed.size).toBe(0);
  });

  it("are those of one server when it is asked for", async () => {
    await GET(new Request("http://dashboard/api/logs?server=s2"));
    expect([...followed.keys()]).toEqual(["s2 blog/web@production"]);
  });

  it("leave out what an account held to some projects may not see, whatever it asks for", async () => {
    projects = ["blog"];
    await GET(new Request("http://dashboard/api/logs"));
    expect([...followed.keys()]).toEqual(["s2 blog/web@production"]);
    followed.clear();
    await GET(new Request("http://dashboard/api/logs?server=s1"));
    expect(followed.size).toBe(0);
  });

  it("take in a service that was just deployed", async () => {
    vi.useFakeTimers();
    fleet = [];
    const reader = ((await GET(new Request("http://dashboard/api/logs"))).body as ReadableStream<Uint8Array>).getReader();
    expect(followed.size).toBe(0);
    fleet = [on("s1", "shop")];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(followed.size).toBe(1);
    await reader.cancel();
    vi.useRealTimers();
  });
});
