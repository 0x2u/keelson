import { describe, expect, it } from "vitest";
import { backupDefaults, backupDefaultsOps, backupTargetOf, canBackUpVolumes, destinationChoice, runsDatabaseServer, unbackedVolumes, volumeDatabase, volumeDatabaseName } from "@/lib/volume-backup-core";

const project = (services: Record<string, unknown> = {}, environments?: unknown) => ({
  project: "shop",
  services: { web: { kind: "container", image: "nginx", run: { volumes: ["uploads:/app/uploads", "cache:/cache:ro", "/srv/shared:/shared", "uploads:/again"] } }, ...services },
  resources: { volumes: { uploads: {}, cache: {} } },
  ...(environments ? { environments } : {}),
});

const files = (volume: string) => ({ kind: "database", engine: "volume", volume });

describe("the volumes nothing backs up", () => {
  it("are the named volumes a container mounts, once each, never a directory of the server", () => {
    expect(unbackedVolumes(project(), "web", "production")).toEqual(["uploads", "cache"]);
  });

  it("leave out the ones a volume database saves", () => {
    expect(unbackedVolumes(project({ saved: files("uploads") }), "web", "production")).toEqual(["cache"]);
    // Another engine that names the volume saves one file of it, not its files.
    expect(unbackedVolumes(project({ db: { kind: "database", engine: "sqlite", volume: "uploads", path: "app.db" } }), "web", "production")).toEqual(["uploads", "cache"]);
  });

  it("follow the environment's patch of the service and of the database", () => {
    const patched = project({ saved: files("cache") }, { staging: { services: { web: { run: { volumes: ["uploads:/data"] } }, saved: { volume: "uploads" } } } });
    expect(unbackedVolumes(patched, "web", "staging")).toEqual([]);
    expect(unbackedVolumes(patched, "web", "production")).toEqual(["uploads"]);
  });

  it("are none for what is not a container, or a file without volumes", () => {
    expect(unbackedVolumes(project({ nightly: { kind: "job", run: { volumes: ["uploads:/u"] } } }), "nightly", "production")).toEqual([]);
    expect(unbackedVolumes(project(), "absent", "production")).toEqual([]);
    expect(unbackedVolumes(undefined, "web", "production")).toEqual([]);
  });
});

describe("a container that is a database server", () => {
  const runs = (image: string) => runsDatabaseServer({ services: { db: { kind: "container", image } } }, "db", "production");

  it("is known by its image, whatever its registry, tag or variant", () => {
    for (const image of ["postgres", "postgres:17-alpine", "docker.io/library/mariadb:11", "timescale/timescaledb-ha:pg17", "pgvector/pgvector:pg17", "bitnami/postgresql", "localhost:5000/mysql@sha256:abc", "mongo:8"]) {
      expect(runs(image), image).toBe(true);
    }
  });

  it("is not an application that only names one", () => {
    for (const image of ["ghcr.io/postgres/app", "phpmyadmin:5", "mongo-express", "postgres-exporter", "nginx:postgres", ""]) expect(runs(image), image).toBe(false);
  });
});

describe("the backup added for a volume", () => {
  it("takes a free service name", () => {
    expect(volumeDatabaseName(project(), "uploads")).toBe("uploads-files");
    expect(volumeDatabaseName(project({ "uploads-files": {}, "uploads-files-2": {} }), "uploads")).toBe("uploads-files-3");
  });

  it("writes the key and destinations it is given, and no destination when there is none", () => {
    expect(volumeDatabase("data", { recipients: ["age1abc"], destinations: [{ connection: "s3/offsite" }] }).backups).toEqual({
      schedule: "0 3 * * *",
      recipients: ["age1abc"],
      destinations: [{ connection: "s3/offsite" }],
    });
    expect(volumeDatabase("data", { recipients: ["age1abc"], destinations: [] }).backups).not.toHaveProperty("destinations");
  });

  it("reuses another database's key only when it has one: a backup without a key fails", () => {
    const doc = project({ db: { kind: "database", engine: "postgres", backups: { schedule: "0 1 * * *", destinations: [{ local: "/b" }] } } });
    expect(backupTargetOf(doc, "db", "production")).toBeUndefined();
    const keyed = project(
      { db: { kind: "database", engine: "postgres", backups: { recipients: ["age1abc"], destinations: [{ local: "/b" }] } } },
      { production: { services: { db: { backups: { destinations: [{ connection: "s3/offsite" }] } } } } },
    );
    expect(backupTargetOf(keyed, "db", "production")).toEqual({ recipients: ["age1abc"], destinations: [{ connection: "s3/offsite" }] });
    expect(backupTargetOf(keyed, "db", "staging")).toEqual({ recipients: ["age1abc"], destinations: [{ local: "/b" }] });
  });

  it("is offered only by an agent that implements the engine", () => {
    expect(canBackUpVolumes([{ family: "engine", name: "volume", state: "I", summary: "" }])).toBe(true);
    expect(canBackUpVolumes([{ family: "engine", name: "volume", state: "R", summary: "" }])).toBe(false);
    expect(canBackUpVolumes([{ family: "engine", name: "sqlite", state: "I", summary: "" }])).toBe(false);
  });
});

describe("the server's own backup key", () => {
  it("leaves a new backup with nothing to say but its schedule", () => {
    expect(volumeDatabase("data", { recipients: [], destinations: [] }).backups).toEqual({ schedule: "0 3 * * *" });
  });

  it("is read from the server's file, none when it has no such section", () => {
    expect(backupDefaults({ platform: { backups: { recipients: ["age1abc"], destinations: [{ connection: "s3/offsite" }] } } })).toEqual({ recipients: ["age1abc"], destinations: [{ connection: "s3/offsite" }] });
    for (const doc of [undefined, null, {}, { platform: { backups: null } }]) expect(backupDefaults(doc)).toEqual({ recipients: [], destinations: [] });
  });

  it("is written with its destination, and destinations the form cannot show are left as they are", () => {
    expect(backupDefaultsOps(["age1abc", " "], "s3/offsite")).toEqual([{ op: "set", path: ["platform", "backups"], value: { recipients: ["age1abc"], destinations: [{ connection: "s3/offsite" }] } }]);
    expect(backupDefaultsOps(["age1abc"], "local")).toEqual([{ op: "set", path: ["platform", "backups"], value: { recipients: ["age1abc"] } }]);
    // The backups of the server itself live in the same section: they stay.
    expect(backupDefaultsOps(["age1abc"], "local", { schedule: "@daily" })).toEqual([{ op: "set", path: ["platform", "backups"], value: { recipients: ["age1abc"], server: { schedule: "@daily" } } }]);
    expect(destinationChoice([{ local: "/b" }])).toBe("file");
    expect(backupDefaultsOps(["age1abc"], "file")).toEqual([{ op: "set", path: ["platform", "backups", "recipients"], value: ["age1abc"] }]);
    expect(backupDefaultsOps([""], "s3/offsite")).toEqual([{ op: "delete", path: ["platform", "backups"] }]);
  });
});
