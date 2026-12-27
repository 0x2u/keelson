import { describe, expect, it } from "vitest";
import type { BackupInfo, Ref } from "@/contract/types";
import { localBackups, offsitePlan } from "@/lib/offsite-core";
import { service } from "./fixtures";

const backups = (over: Partial<BackupInfo> = {}): BackupInfo => ({ schedule: "0 3 * * *", timezone: "UTC", keep: 7, keep_days: 0, paused: false, destinations: ["local:/var/backups"], recipients: 1, ...over });
const database = (name: string, b?: BackupInfo, over = {}) => service({ service: name, kind: "database", database: { engine: "postgres", managed: true, has_password: true, ...(b ? { backups: b } : {}) }, ...over });
const local = (project: string, name: string, env = "production"): Ref => ({ project, service: name, env });

describe("the backups that stay on their server", () => {
  it("are those with nothing but directories as destinations, or with none: the agent then uses its own", () => {
    const found = localBackups([
      database("here", backups()),
      database("default", backups({ destinations: [] })),
      database("both", backups({ destinations: ["local:/var/backups", "s3/backups"] })),
      database("away", backups({ destinations: ["s3/backups"] })),
      database("paused", backups({ paused: true })),
      database("none"),
      database("off", backups(), { enabled: false }),
      service({ service: "web" }),
    ]);
    expect(found.map((d) => d.service)).toEqual(["here", "default"]);
  });
});

describe("sending them to a bucket", () => {
  const to = { connection: "s3/backups" };
  const own = { backups: { destinations: [{ local: "/var/backups" }] } };

  it("adds the bucket where each file names its destinations, once, and keeps the directory", () => {
    const doc = { project: "shop", services: { db: own }, environments: { production: {}, staging: {}, dev: { services: { db: own } } } };
    const plan = offsitePlan({ platform: { backups: { recipients: ["age1x"], destinations: [to] } } }, new Map([["shop", doc]]), [local("shop", "db"), local("shop", "db", "staging"), local("shop", "db", "dev")], "s3/backups");
    expect(plan).toEqual({
      server: [],
      projects: [
        {
          project: "shop",
          ops: [
            { op: "insert", path: ["services", "db", "backups", "destinations"], index: -1, value: to },
            { op: "insert", path: ["environments", "dev", "services", "db", "backups", "destinations"], index: -1, value: to },
          ],
        },
      ],
    });
  });

  it("changes the server's own destinations for the databases that name none, keeping where they are now", () => {
    const docs = new Map([["shop", { services: { db: { backups: { schedule: "@daily" } } } }]]);
    const set = (value: unknown) => ({ server: [{ op: "set", path: ["platform", "backups", "destinations"], value }], projects: [] });
    expect(offsitePlan({}, docs, [local("shop", "db"), local("shop", "db", "staging")], "s3/backups", "/data/backups")).toEqual(set([{ local: "/data/backups" }, to]));
    expect(offsitePlan({ platform: { backups: { destinations: [{ local: "/b" }] } } }, docs, [local("shop", "db")], "s3/backups", "/data/backups")).toEqual(set([{ local: "/b" }, to]));
  });

  it("makes the bucket the default of the databases to come when there is none yet, and leaves another bucket alone", () => {
    expect(offsitePlan({}, new Map(), [], "s3/backups").server).toEqual([{ op: "set", path: ["platform", "backups", "destinations"], value: [to] }]);
    expect(offsitePlan({ platform: { backups: { destinations: [{ connection: "s3/other" }] } } }, new Map(), [], "s3/backups").server).toEqual([]);
  });
});
