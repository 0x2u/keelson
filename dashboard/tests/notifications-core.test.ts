import { describe, expect, it } from "vitest";
import type { ConnectionView } from "@/contract/types";
import {
  buildCard,
  channelStatuses,
  channelsOps,
  DEFAULT_EVENTS,
  durationSeconds,
  effectiveChannels,
  effectiveEvents,
  KNOWN_EVENTS,
  orderCards,
  parseRules,
  rulesDraft,
  rulesOps,
  testSummary,
  toggleEvent,
  type NotificationsBlock,
} from "@/lib/notifications-core";
import { readNotifications } from "@/lib/notifications-read";
import { pickerData } from "@/lib/connections-core";
import { CONNECTION_TYPES } from "./connection-types";
import { meta, project, snapshot } from "./fixtures";

/** The section of a file, which must be readable. */
function block(content: string): NotificationsBlock {
  const r = readNotifications(content);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

const view = (over: Partial<ConnectionView> = {}): ConnectionView => ({ name: "telegram/ops", type: "telegram", defined: true, fields: {}, secrets_set: ["token"], missing: [], used_by: [], ...over });

describe("reading the notifications section", () => {
  it("finds nothing when the file has no section", () => {
    const b = block("name: vps-1\n");
    expect(b.present).toBe(false);
    expect(b.channels).toEqual([]);
    expect(b.events).toBeNull();
  });

  it("reads a section written by the agent's edits (block lists, nested thresholds)", () => {
    const b = block(
      [
        "name: vps-1",
        "notifications:",
        "  name: Production",
        "  events:",
        "    - deployment.failed",
        "    - service.down",
        "  channels:",
        "    - telegram/ops",
        "    - webhook/pager",
        "  thresholds:",
        "    disk_percent: 90",
        "    memory_percent: 80",
        "  cooldown: 10m",
        "observed: []",
        "",
      ].join("\n"),
    );
    expect(b).toMatchObject({ present: true, name: "Production", events: ["deployment.failed", "service.down"], channels: ["telegram/ops", "webhook/pager"], diskPercent: 90, memoryPercent: 80, certWarnDays: null, cooldown: "10m" });
    expect(b.has.has("thresholds.disk_percent")).toBe(true);
    expect(b.has.has("thresholds.cert_warn_days")).toBe(false);
  });

  it("reads flow lists, quotes, comments and a list at the key's own indent", () => {
    const b = block(["notifications: # where it goes", "  channels: [telegram/ops, \"webhook/pager\"] # two", "  events:", "  - 'job.failed'", "  cooldown: \"5m\"", ""].join("\n"));
    expect(b.channels).toEqual(["telegram/ops", "webhook/pager"]);
    expect(b.events).toEqual(["job.failed"]);
    expect(b.cooldown).toBe("5m");
  });

  it("tells an empty list from an absent key", () => {
    expect(block("notifications:\n  events: []\n").events).toEqual([]);
    expect(block("notifications:\n  channels: [telegram/ops]\n").events).toBeNull();
    expect(block("notifications: {}\n")).toMatchObject({ present: true, channels: [] });
  });

  it("ends the section at the next top-level key and ignores the same word further down", () => {
    const b = block("notifications:\n  channels: [telegram/ops]\nprojects:\n  notifications:\n    channels: [other/x]\n");
    expect(b.channels).toEqual(["telegram/ops"]);
  });

  it("reads the section however its YAML is written, and edits only the key asked for", () => {
    const written = block("notifications:\n  events:\n    - service.down\n  channels: [telegram/ops]\n  thresholds: {disk_percent: 85}\n# adopted one by one\nobserved:\n  - b42-api\n");
    expect(written).toMatchObject({ channels: ["telegram/ops"], events: ["service.down"], diskPercent: 85, memoryPercent: null });
    expect(rulesOps(written, { diskPercent: 90 })).toEqual([{ op: "set", path: ["notifications", "thresholds", "disk_percent"], value: 90 }]);
    expect(rulesOps(written, { diskPercent: null })).toEqual([
      { op: "delete", path: ["notifications", "thresholds", "disk_percent"] },
      { op: "delete", path: ["notifications", "thresholds"] },
    ]);

    expect(block('notifications: {channels: [telegram/ops], thresholds: {disk_percent: 85, memory_percent: 95}, cooldown: "5m"}\n')).toMatchObject({ channels: ["telegram/ops"], diskPercent: 85, memoryPercent: 95, cooldown: "5m" });
    expect(block("notifications:\n  channels: &ops\n    - telegram/ops\n  events: [\n    service.down,\n    job.failed,\n  ]\n")).toMatchObject({ channels: ["telegram/ops"], events: ["service.down", "job.failed"] });
  });

  it("refuses what it cannot read instead of guessing", () => {
    for (const bad of ["notifications:\n  channels: [telegram/ops\n", "notifications:\n  thresholds: 85\n", "notifications:\n  channels:\n    - name: x\n", "notifications:\n  channels: *ref\n", "notifications:\n  thresholds:\n    disk_percent: lots\n", "notifications: [a]\n"]) {
      const r = readNotifications(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error).toContain("Edit the file");
    }
  });
});

describe("the edits of channels", () => {
  const server = (channels: string[], extra = "") => block(`notifications:\n  channels: [${channels.join(", ")}]\n${extra}`);

  it("sets the key, which creates the section when the file has none", () => {
    expect(channelsOps("server", block("name: x\n"), { channels: ["telegram/ops"] })).toEqual([{ op: "set", path: ["notifications", "channels"], value: ["telegram/ops"] }]);
  });

  it("writes nothing when the file already says it", () => {
    expect(channelsOps("server", server(["telegram/ops"]), { channels: ["telegram/ops"] })).toEqual([]);
    expect(channelsOps("server", block("name: x\n"), { channels: [] })).toEqual([]);
  });

  it("replaces the list when it differs", () => {
    expect(channelsOps("server", server(["telegram/ops"]), { channels: ["telegram/ops", "webhook/pager"] })).toEqual([{ op: "set", path: ["notifications", "channels"], value: ["telegram/ops", "webhook/pager"] }]);
  });

  it("deletes the key when no channel is left, but only when it is there", () => {
    expect(channelsOps("server", server(["telegram/ops"]), { channels: [] })).toEqual([{ op: "delete", path: ["notifications", "channels"] }]);
    // `events` is there and `channels` is not: a delete of a missing key would be refused by the agent
    expect(channelsOps("server", block("notifications:\n  events: [job.failed]\n"), { channels: [] })).toEqual([]);
  });

  it("keeps a server's section when its channels go: it still holds its rules", () => {
    expect(channelsOps("server", server(["telegram/ops"], "  cooldown: 5m\n"), { channels: [] })).toEqual([{ op: "delete", path: ["notifications", "channels"] }]);
  });

  it("removes a project's whole override when nothing is left of it", () => {
    expect(channelsOps("project", server(["telegram/ops"]), { channels: [], events: null })).toEqual([{ op: "delete", path: ["notifications"] }]);
    expect(channelsOps("project", server(["telegram/ops"], "  events: [job.failed]\n"), { channels: [] })).toEqual([{ op: "delete", path: ["notifications", "channels"] }]);
  });

  it("reads empty events differently for a server (nothing is sent) and a project (the server's)", () => {
    expect(channelsOps("server", server(["telegram/ops"]), { channels: ["telegram/ops"], events: [] })).toEqual([{ op: "set", path: ["notifications", "events"], value: [] }]);
    expect(channelsOps("project", server(["telegram/ops"], "  events: [job.failed]\n"), { channels: ["telegram/ops"], events: [] })).toEqual([{ op: "delete", path: ["notifications", "events"] }]);
  });

  it("sets events together with channels", () => {
    expect(channelsOps("project", block("name: x\n"), { channels: ["telegram/ops"], events: ["deployment.failed"] })).toEqual([
      { op: "set", path: ["notifications", "channels"], value: ["telegram/ops"] },
      { op: "set", path: ["notifications", "events"], value: ["deployment.failed"] },
    ]);
  });
});

describe("the edits of the rules", () => {
  it("sets only what changed", () => {
    const current = block("notifications:\n  thresholds:\n    disk_percent: 90\n  cooldown: 5m\n");
    expect(rulesOps(current, { diskPercent: 90, memoryPercent: 80, cooldown: "5m" })).toEqual([{ op: "set", path: ["notifications", "thresholds", "memory_percent"], value: 80 }]);
  });

  it("deletes a threshold back to the default, and the emptied thresholds with it", () => {
    const current = block("notifications:\n  thresholds:\n    disk_percent: 90\n");
    expect(rulesOps(current, { diskPercent: null })).toEqual([
      { op: "delete", path: ["notifications", "thresholds", "disk_percent"] },
      { op: "delete", path: ["notifications", "thresholds"] },
    ]);
    expect(rulesOps(current, { memoryPercent: null })).toEqual([]);
  });

  it("goes back to the default events by deleting the key", () => {
    expect(rulesOps(block("notifications:\n  events: [job.failed]\n"), { events: null })).toEqual([{ op: "delete", path: ["notifications", "events"] }]);
    expect(rulesOps(block("name: x\n"), { events: [] })).toEqual([{ op: "set", path: ["notifications", "events"], value: [] }]);
  });

  it("leaves the keys it is not told about", () => {
    expect(rulesOps(block("notifications:\n  cooldown: 5m\n"), {})).toEqual([]);
  });
});

describe("the rules form", () => {
  it("shows an unset value as empty, which means the default", () => {
    expect(rulesDraft(undefined)).toEqual({ diskPercent: "", memoryPercent: "", certWarnDays: "", cooldown: "" });
    expect(rulesDraft(block("notifications:\n  thresholds:\n    disk_percent: 90\n  cooldown: 10m\n"))).toEqual({ diskPercent: "90", memoryPercent: "", certWarnDays: "", cooldown: "10m" });
  });

  it("parses numbers and durations, empty as null", () => {
    expect(parseRules({ diskPercent: "90", memoryPercent: "", certWarnDays: "30", cooldown: "1d12h" })).toEqual({ ok: true, value: { diskPercent: 90, memoryPercent: null, certWarnDays: 30, cooldown: "1d12h" } });
  });

  it("names every field that is wrong", () => {
    const r = parseRules({ diskPercent: "0", memoryPercent: "101", certWarnDays: "400", cooldown: "soon" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["certWarnDays", "cooldown", "diskPercent", "memoryPercent"]);
    const word = parseRules({ diskPercent: "a lot", memoryPercent: "", certWarnDays: "", cooldown: "" });
    expect(word.ok).toBe(false);
  });

  it("reads the agent's units, days included", () => {
    expect(durationSeconds("90s")).toBe(90);
    expect(durationSeconds("1h30m")).toBe(5400);
    expect(durationSeconds("7d")).toBe(7 * 86_400);
    expect(durationSeconds("5")).toBeNull();
    expect(durationSeconds("")).toBeNull();
  });
});

describe("whether a server holds its channels", () => {
  it("is ready when the connection is declared and has its secrets", () => {
    expect(channelStatuses(["telegram/ops"], [view()], true)).toMatchObject([{ ref: "telegram/ops", type: "telegram", name: "ops", state: "ready" }]);
  });

  it("is absent when the server does not declare it, even if it holds secrets", () => {
    expect(channelStatuses(["telegram/ops"], [], true)[0]).toMatchObject({ state: "absent", message: "telegram/ops is not on this server." });
    expect(channelStatuses(["telegram/ops"], [view({ defined: false })], true)[0].state).toBe("absent");
  });

  it("is incomplete when a required secret has no value", () => {
    expect(channelStatuses(["telegram/ops"], [view({ missing: ["token"] })], true)[0]).toMatchObject({ state: "incomplete", message: expect.stringContaining("token") });
  });

  it("is invalid when it is not type/name, and unknown when the server does not answer", () => {
    expect(channelStatuses(["ops"], [], true)[0].state).toBe("invalid");
    expect(channelStatuses(["telegram/ops"], [], false)[0].state).toBe("unknown");
  });
});

describe("what a project is told", () => {
  it("uses its own channels, else the server's", () => {
    expect(effectiveChannels(["telegram/ops"], { channels: ["webhook/pager"], events: [] })).toEqual({ channels: ["webhook/pager"], from: "project" });
    expect(effectiveChannels(["telegram/ops"], { channels: [], events: ["job.failed"] })).toEqual({ channels: ["telegram/ops"], from: "server" });
    expect(effectiveChannels(["telegram/ops"], undefined)).toEqual({ channels: ["telegram/ops"], from: "server" });
  });

  it("uses its own events, else the server's, else the default", () => {
    expect(effectiveEvents(["job.failed"], { channels: [], events: ["service.down"] })).toEqual(["service.down"]);
    expect(effectiveEvents(["job.failed"], undefined)).toEqual(["job.failed"]);
    expect(effectiveEvents(null, { channels: ["webhook/pager"], events: [] })).toEqual([...DEFAULT_EVENTS]);
  });

  it("keeps the events in the agent's order when one is ticked or unticked", () => {
    expect(toggleEvent(["service.down"], "deployment.failed", true)).toEqual(["deployment.failed", "service.down"]);
    expect(toggleEvent(["deployment.failed", "service.down"], "service.down", false)).toEqual(["deployment.failed"]);
    expect(toggleEvent(["made.up"], "job.failed", true)).toEqual(["job.failed", "made.up"]);
  });

  it("lists only events the agent sends, without repeats", () => {
    const values = KNOWN_EVENTS.map((e) => e.value);
    expect(new Set(values).size).toBe(values.length);
    for (const e of DEFAULT_EVENTS) expect(values).toContain(e);
  });
});

describe("a test of the channels", () => {
  it("says it when nothing is configured", () => {
    expect(testSummary({ channels: [] }).tone).toBe("warning");
  });
  it("says whether all, some or none arrived", () => {
    expect(testSummary({ channels: [{ channel: "telegram/ops", ok: true }] }).tone).toBe("success");
    expect(testSummary({ channels: [{ channel: "a/b", ok: true }, { channel: "c/d", ok: false, reason: "timeout" }] })).toEqual({ tone: "warning", text: "The test message reached 1 of 2 channels." });
    expect(testSummary({ channels: [{ channel: "a/b", ok: false, reason: "rejected" }] }).tone).toBe("danger");
  });
});

describe("the page's cards", () => {
  const picker = pickerData([], CONNECTION_TYPES, "notifications", "s1");
  const config = (content: string) => ({ ok: true as const, value: { hash: "h", block: block(content) } });

  it("lists the channels with their state, and the projects with what they override", () => {
    const card = buildCard({
      snapshot: snapshot({
        connections: [view()],
        projects: [project({ name: "shop", notifications: { channels: ["webhook/pager"], events: [] } }), project({ name: "blog" }), project({ name: "api", notifications: { channels: [], events: ["job.failed"] } })],
      }),
      config: config("notifications:\n  channels: [telegram/ops, webhook/gone]\n"),
      history: [],
      picker,
    });
    expect(card.channels.map((c) => [c.ref, c.state])).toEqual([
      ["telegram/ops", "ready"],
      ["webhook/gone", "absent"],
    ]);
    expect(card.overrides.map((o) => [o.project, o.overridden])).toEqual([
      ["api", true],
      ["shop", true],
      ["blog", false],
    ]);
    expect(card.overrides[1].channels[0]).toMatchObject({ ref: "webhook/pager", state: "absent" });
    expect(card.writable).toBe(true);
  });

  it("claims nothing about a server that does not answer, and does not let it be written", () => {
    const card = buildCard({ snapshot: snapshot({ reach: "down", error: "connection refused", info: undefined }), history: [], picker });
    expect(card.writable).toBe(false);
    expect(card.channels).toEqual([]);
    expect(card.config).toBeUndefined();
  });

  it("does not let a read-only agent or a server without a deploy secret be written", () => {
    expect(buildCard({ snapshot: snapshot({ info: { ...snapshot().info!, read_only: true } }), config: config("name: x\n"), history: [], picker }).writable).toBe(false);
    expect(buildCard({ snapshot: snapshot({ server: meta({ canDeploy: false }) }), config: config("name: x\n"), history: [], picker }).writable).toBe(false);
  });

  it("puts the servers that need a look first", () => {
    const card = (id: string, name: string, over: Parameters<typeof snapshot>[0], content = "name: x\n") => buildCard({ snapshot: snapshot({ server: meta({ id, name }), ...over }), config: config(content), history: [], picker });
    const ordered = orderCards([
      card("s1", "alpha", {}),
      card("s2", "bravo", { connections: [] }, "notifications:\n  channels: [telegram/ops]\n"),
      card("s3", "charlie", { reach: "down" }),
    ]);
    expect(ordered.map((c) => c.serverName)).toEqual(["charlie", "bravo", "alpha"]);
  });
});
