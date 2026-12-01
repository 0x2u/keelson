import { describe, expect, it } from "vitest";
import { outcomeMessage } from "@/lib/connection-outcome-core";
import type { ServerOutcome } from "@/lib/ops/connections";

const o = (over: Partial<ServerOutcome>): ServerOutcome => ({ serverId: "s1", serverName: "vps-1", action: "push", ok: true, ...over });

describe("outcomeMessage", () => {
  it("is a plain success when no server was involved", () => {
    expect(outcomeMessage("Saved telegram/ops", { servers: [] })).toEqual({ tone: "success", title: "Saved telegram/ops" });
  });

  it("names the servers that got it", () => {
    expect(outcomeMessage("Saved", { servers: [o({}), o({ serverId: "s2", serverName: "vps-2" })] })).toEqual({ tone: "success", title: "Saved", description: "Pushed to vps-1, vps-2." });
    expect(outcomeMessage("Removed", { servers: [o({ action: "remove" })] })).toMatchObject({ description: "Removed from vps-1." });
  });

  it("is a warning that names the server that failed and what to do", () => {
    const m = outcomeMessage("Saved", { servers: [o({}), o({ serverId: "s2", serverName: "vps-2", ok: false, message: "the agent is not available" })] });
    expect(m.tone).toBe("warning");
    expect(m.title).toBe("Saved, but not on every server");
    expect(m.description).toBe("Pushed to vps-1. vps-2: the agent is not available. It shows as out of date until you push it again.");
  });

  it("says to try again for a removal that failed", () => {
    expect(outcomeMessage("Removed", { servers: [o({ action: "remove", ok: false })] }).description).toBe("vps-1: failed. Try again.");
  });
});
