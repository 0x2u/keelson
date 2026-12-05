import { describe, expect, it } from "vitest";
import { pathOf } from "@/contract/endpoints";
import { AgentError, EtagCache, SseParser, backoffMs, isBusy, isChanged, isConflict, isInvalid, isNotFound, isUnreachable, parseErrorBody, queryString, refKey, scrub } from "@/lib/agent-core";
import { follow, type FollowedFrame } from "@/lib/agent-follow";

describe("what a failure says", () => {
  const body = { error: "the file changed", code: "changed", hash: "abc", issues: [{ severity: "error", path: "a.b", message: "bad" }] };

  it("reads an ErrorBody with its code, issues and hash", () => {
    expect(parseErrorBody(body)).toEqual(body);
    const err = new AgentError(409, "the file changed", parseErrorBody(body));
    expect([err.code, err.hash, err.issues]).toEqual(["changed", "abc", body.issues]);
    expect(isChanged(err)).toBe(true);
    expect([isInvalid(err), isBusy(err), isNotFound(err), isConflict(err), isUnreachable(err)]).toEqual([false, false, false, false, false]);
  });

  it("keeps the finer reason of a failure that has one", () => {
    const err = new AgentError(409, "ports", parseErrorBody({ error: "ports", code: "conflict", reason: "proxy_ports_busy" }));
    expect([err.code, err.reason]).toEqual(["conflict", "proxy_ports_busy"]);
    expect(new AgentError(409, "x", parseErrorBody({ error: "x", code: "conflict" })).reason).toBeUndefined();
  });

  it("tells every code apart, and an unreachable agent by its status", () => {
    const of = (code: string) => new AgentError(400, "x", parseErrorBody({ error: "x", code }));
    expect([isInvalid(of("invalid")), isBusy(of("busy")), isNotFound(of("not_found")), isConflict(of("conflict"))]).toEqual([true, true, true, true]);
    expect(isUnreachable(new AgentError(0, "cannot reach the agent"))).toBe(true);
    expect(new AgentError(0, "x").issues).toEqual([]);
  });

  it("does not take a router's 404 or an unknown code for an ErrorBody", () => {
    expect(parseErrorBody("not found")).toBeUndefined();
    expect(parseErrorBody({ error: "x", code: "teapot" })).toBeUndefined();
    expect(parseErrorBody({ code: "invalid" })).toBeUndefined();
    expect(parseErrorBody(null)).toBeUndefined();
  });

  it("scrubs the credentials out of a message", () => {
    expect(scrub("token abc123 rejected, secret s3", ["abc123", "s3", ""])).toBe("token [redacted] rejected, secret [redacted]");
  });
});

describe("addresses", () => {
  it("writes the query in a stable order without empty values, an array as repeated keys", () => {
    expect(queryString({ z: 1, a: "x", skip: undefined, none: "", list: ["a", "b"] })).toBe("?a=x&list=a&list=b&z=1");
    expect(queryString(undefined)).toBe("");
    expect(queryString({ a: undefined })).toBe("");
  });

  it("escapes a service reference as one path segment", () => {
    expect(refKey({ project: "shop", service: "web", env: "pr-4" })).toBe("shop/web@pr-4");
    expect(pathOf("GET /v2/services/{ref}", { ref: refKey({ project: "shop", service: "web", env: "production" }) })).toBe("/v2/services/shop%2Fweb%40production");
  });
});

describe("the ETag cache", () => {
  it("returns what was set and drops the least recently used first", () => {
    const cache = new EtagCache(2);
    cache.set("a", "1", "A");
    cache.set("b", "2", "B");
    cache.get("a");
    cache.set("c", "3", "C");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toEqual({ etag: "1", body: "A" });
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe("the event stream parser", () => {
  it("reads frames split anywhere in the chunks, with their id, event and multi-line data, ignoring keep-alives", () => {
    const p = new SseParser();
    const text = ": keep-alive\n\nid: 7\nevent: deployment.updated\ndata: {\"a\":\ndata: 1}\n\nevent: resync\ndata: {}\n\n";
    const frames = [...text].flatMap((c) => p.push(c));
    expect(frames).toEqual([
      { id: "7", event: "deployment.updated", data: '{"a":\n1}' },
      { event: "resync", data: "{}" },
    ]);
  });

  it("accepts CRLF and drops a frame without data", () => {
    expect(new SseParser().push("id: 1\r\nevent: x\r\n\r\ndata: ok\r\n\r\n")).toEqual([{ event: "message", data: "ok" }]);
  });

  it("drops a frame beyond its bound and goes on with the next", () => {
    const p = new SseParser(16);
    expect(p.push(`data: ${"x".repeat(40)}`)).toEqual([]);
    expect(p.push("\n\ndata: fine\n\n")).toEqual([{ event: "message", data: "fine" }]);
  });
});

describe("the reconnection delay", () => {
  it("doubles from the base up to the cap, with a quarter of jitter at most", () => {
    expect([0, 1, 2, 3].map((a) => backoffMs(a, 0))).toEqual([375, 750, 1500, 3000]);
    expect(backoffMs(20, 0)).toBe(22_500);
    expect(backoffMs(0, 0.999)).toBe(500);
  });
});

describe("following a stream", () => {
  interface F extends FollowedFrame {
    n: number;
  }
  const frame = (n: number, id = String(n)): F => ({ id, event: "e", n });

  it("resumes after the last frame seen, reports the state and backs off between failures", async () => {
    const asked: (string | undefined)[] = [];
    const states: string[] = [];
    const seen: number[] = [];
    const delays: number[] = [];
    const controller = new AbortController();
    const attempts = [
      async () => (async function* () { yield frame(1); yield frame(2); })(),
      async () => { throw new Error("refused"); },
      async () => { throw new Error("refused"); },
      async () => (async function* () { yield frame(3); controller.abort(); })(),
    ];
    await follow<F>({
      signal: controller.signal,
      after: "0",
      random: () => 0,
      sleep: async (ms) => void delays.push(ms),
      connect: async (last) => {
        asked.push(last);
        return (await attempts[asked.length - 1]!()) as AsyncIterable<F>;
      },
      onFrame: (f) => seen.push(f.n),
      onState: (s) => states.push(s.connected ? "up" : `down:${s.error}`),
    });
    expect(asked).toEqual(["0", "2", "2", "2"]);
    expect(seen).toEqual([1, 2, 3]);
    expect(states).toEqual(["up", "down:the stream ended", "down:refused", "down:refused", "up"]);
    // a stream that worked starts the delay over; each failure after it doubles it
    expect(delays).toEqual([375, 750, 1500]);
  });
});
