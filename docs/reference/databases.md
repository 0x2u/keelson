# Databases and backups

A database is a service of `kind: database`. The agent backs it up on a schedule, encrypted and verified, and restores a backup on request. A database is either **managed** (the agent creates the role and the database for it on the server's PostgreSQL) or **external** (a server that you run). Both get the same backups and the same guided restore.

Two engines are implemented. **PostgreSQL** is backed up, restored, restore-tested and probed. **SQLite** (a database file) is backed up, restore-tested and probed the same way, but a restore over the file is done by hand (see [SQLite](#sqlite)). The other engines of the registry (`mysql`, `mariadb`, `mongodb`, `redis`, `clickhouse`) are reserved names, refused by the validator (`keelson-agent capabilities` lists them).

## Declaring a database

```yaml
schema: 2
project: shop
services:
  web:
    kind: container
    image: ghcr.io/example/shop
    run: {port: 3000, health: {path: /healthz}}
    uses:
      - {database: db, env: DATABASE_URL}     # the URL of the database, with its password, in this variable
    before_activate:
      - {name: backup, backup: db}            # a pre-deploy backup before a new version takes over
  db:
    kind: database
    engine: postgres
    managed: true                             # on the platform PostgreSQL; see "Managed PostgreSQL"
    backups:
      schedule: "40 3 * * *"
      timezone: Europe/Berlin
      keep: 14
      keep_days: 30
      keep_pre_deploy: 5
      recipients: ["age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p"]
      destinations:
        - {connection: s3/backups}
        - {local: /var/backups/shop}
routes:
  - {host: shop.example.com, to: web}
```

An external server is declared with its address, and its password stays in a connection:

```yaml
  db:
    kind: database
    engine: postgres
    host: 10.0.0.5                       # required without managed
    port: 5432                           # default 5432
    database: shop                       # required: the PostgreSQL database
    user: shop                           # required
    ssl_mode: require                    # optional: disable|allow|prefer|require|verify-ca|verify-full (PGSSLMODE)
    version: 16                          # optional client major; empty = the server's, detected
    network: host                        # Docker network of the throwaway containers; default host
    uses: [{connection: postgres/shop-db}]   # supplies the password, a secret read at every run
```

| Key | Default | Meaning |
|---|---|---|
| `engine` | none, required | `postgres` or `sqlite`. |
| `managed` | `false` | A postgres database on the platform PostgreSQL. A database is managed or has a `host`, not both. |
| `shared` | `false` | Marks a managed database as shared between projects. Accepted on a managed database only, and reported in its view. |
| `host`, `port`, `database`, `user`, `ssl_mode`, `version`, `network` | see above | An external postgres server. `database` and `user` are required. The password is the secret `password` of the `postgres/<name>` connection the service lists in `uses`, so a rotation needs no restart. |
| `volume`, `path` | none | For `sqlite`: either `path` relative inside `volume`, a volume declared in `resources.volumes` (`volume: data`, `path: app.db`), or `path` alone, the absolute path of the file on the server. An absolute `path` with `volume`, a relative one without, `..`, `:` and a file at the root of the server are refused. See [SQLite](#sqlite). |
| `backups` | none | Without it the database is only visible. |

Keelson never creates or changes an external database. Passwords never reach a file, the dashboard or a log.

## Backups

```yaml
backups:
  schedule: "0 3 * * *"        # required: 5-field cron, a descriptor, or "@every 6h"
  timezone: Europe/Berlin      # default UTC
  recipients: [age1...]        # age public keys
  keep: 14
  keep_days: 30
  keep_pre_deploy: 5
  timeout: 30m
  alert_after: 1
  realert_after: 24h
  catch_up: false
  paused: false
  destinations:
    - {local: /var/backups/shop}
    - {connection: s3/backups}
```

| Key | Default | Meaning |
|---|---|---|
| `schedule` | none, required | When to back up. |
| `timezone` | `UTC` | The clock of the schedule. |
| `recipients` | none | The age X25519 public keys (`age1...`) the dump is encrypted to. A backup needs at least one, or it fails; only age X25519 keys are accepted. |
| `keep` | `14` | The newest N scheduled backups kept (at least 1). |
| `keep_days` | `0` | Also delete backups older than N days; `0` is off. |
| `keep_pre_deploy` | `5` | How many pre-deploy backups are kept, and as many pre-restore ones. |
| `timeout` | `30m` | How long a backup may take. |
| `alert_after`, `realert_after`, `catch_up`, `paused` | as for a [job](./jobs.md) | A backup is a scheduled run, with the same alerts (`job.failed`, `job.recovered`, `job.missed`). |
| `destinations` | the agent's `<data-dir>/backups` | Where a backup goes. Each entry is exactly one of `local: <absolute path>` or `connection: s3/<name>`. Without a destination the validator warns that backups stay in the agent's default directory, on the same disk as the data. |

Scheduled backups appear as runs of the database service: `GET /v2/services/{ref}/runs` lists them, and `POST /v2/services/{ref}/backups` backs up now.

A run does the following, in this order (a sqlite database differs in steps 1 to 3: see [SQLite](#sqlite)). The first failure ends it, and nothing is stored unless every check passed:

1. Reads the password, finds the client image (`postgres:<version>-alpine`, the server's major version when `version` is not set) and pulls it if the engine does not have it.
2. Runs `pg_dump --format=custom --compress=6 --no-owner --no-privileges` in a throwaway container on the database's Docker network, writing to a private staging directory `<data-dir>/backup-staging/<id>` (mode 0700).
3. Verifies the dump: a second container runs `pg_restore --list`, then `pg_restore -f /dev/null`, which reads all the data (a dump cut short still lists its first objects).
4. Encrypts the dump with age to every recipient, deletes the plaintext, stores `<db>/<db>-<YYYYMMDDTHHMMSSZ>.dump.age` (`.sqlite.age` for a sqlite database) in each destination, then verifies the upload (the stored local file is hashed again, an S3 object is checked with a `HEAD`). A backup never replaces an existing object: when the key is taken, the run tries the key of the next second (ten keys at most) and says so.
5. Applies retention on each destination: it keeps the newest `keep`, deletes those older than `keep_days`, and never deletes the newest backup or the one this run just stored. A retention failure is written to the output and does not fail the backup.
6. Removes the staging directory, whatever happened, and ends the output with a one-line summary.

The destination is the source of truth for which backups exist: the list comes from the directory or the bucket, not from a table of the agent. A file there that does not follow the naming scheme is ignored.

**Behaviour**

- One backup of a database runs at a time. A scheduled backup, a manual one and the `backup` step of a deployment share a lock: the second waits up to 10 minutes. A restore of the same database is refused while a backup runs.
- A `backup` step (in `before_activate`, say) takes a `pre-deploy` backup (the key ends `-pre-deploy.dump.age`), counted by `keep_pre_deploy` and never by `keep`. It reuses a backup of the same database taken in the last two minutes. The safety backup before a restore over the live database is a third kind, `pre-restore`, kept the same way.
- Room is checked before the dump: with a previous backup to compare with, the staging directory and each local destination must have 2.5 times its size free. With none, nothing is refused.
- Every destination must hold the backup. When one refuses, the copies already stored are removed. Listing and restore read the first destination that answers.
- S3 uploads are tried again (three attempts, after one second, then four) after a 5xx, a 429 or a dropped connection, never after a refusal (4xx) or a taken key.
- A backup does not capture roles, their passwords or the grants on tables.

### Encryption

Create a key pair with `age-keygen` on your own machine, put the public key (`age1...`) in `recipients` and keep the secret key (`AGE-SECRET-KEY-1...`) somewhere that is not this server. The agent can write backups it cannot read, and a restore asks for the secret key each time. If you lose the secret key, the backups are unreadable. List several recipients to let several keys read them.

## Restore

`POST /v2/services/{ref}/restore` (signed) takes `{backup, identity, target?, overwrite?, confirm?}` and answers `202 {run_id, target}`. Follow the run in `GET /v2/services/{ref}/runs`.

- By default the backup is restored into a new database, `<database>_restore_<YYYYMMDD>`: the agent runs `CREATE DATABASE` through the `postgres` maintenance database (the role needs `CREATEDB`), then `pg_restore --exit-on-error --no-owner --no-privileges`. A `target` must match `^[A-Za-z_][A-Za-z0-9_]{0,62}$`. If it already exists the run fails before touching anything, and if `pg_restore` fails the new database is left as it is.
- Over the live database only with `target` equal to the configured database, `overwrite: true` and `confirm` equal to its name. It first takes a safety backup of kind `pre-restore`; if that fails, nothing is overwritten. Then it runs `pg_restore --clean --if-exists`, and holds exclusive locks for the whole of its transaction.
- The run fetches the object, decrypts it (a wrong key says so), restores from a read-only mount, and ends with a line of row counts to compare with the source.
- One restore per database at a time (`409`). A configuration reload does not cancel it; an agent restart marks it failed.
- A sqlite database is not restored by the agent: the route answers `409` with the steps, and [Restoring a SQLite file](#restoring-a-sqlite-file) gives them in full.

`POST /v2/services/{ref}/verify-key` (signed) takes `{identity, backup?}` and answers `{ok: true, backup, backup_time}` or `{ok: false, reason}` with `reason` one of `wrong_key`, `not_age`, `no_backup`, `fetch_failed`: the key opens the first block of the newest scheduled backup (or the one named). A success is recorded as a proof.

`POST /v2/services/{ref}/restore-test` (signed) takes `{identity, backup?}` and answers `202 {test_id, backup}`. It restores the backup into a scratch database `<db>_rt_<8 hex>` on the same server, counts the rows of every table in the scratch and in the live database, and always drops the scratch. **Passed** means the restore completed without error, the restored database has at least one table, and it holds a row unless the live database has none. Differences between the two counts are reported, not judged (the backup is older). A pass is recorded as a proof. Results are read with `GET /v2/services/{ref}/restore-tests`; one test, restore or backup runs on a database at a time. For a sqlite database the backup is decrypted into the staging directory, checked with `PRAGMA integrity_check` and its tables counted there, then the tables of the live file are counted; the verdict is the same.

The age secret key is held in memory for one request and nowhere else: not logged, not stored, not in the audit log, not passed to a container.

## SQLite

A sqlite database is a file. It is either in a volume of the project (`volume` and a relative `path`) or anywhere on the server (an absolute `path` alone), such as the file of an application that keeps its data in a Docker named volume of its own:

```yaml
schema: 2
project: better42
services:
  db:
    kind: database
    engine: sqlite
    path: /var/lib/docker/volumes/b42-api-data/_data/b42.sqlite
    backups:
      schedule: "30 3 * * *"
      recipients: ["age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p"]
      keep: 14
      keep_days: 14
      destinations:
        - {local: /var/backups/keelson}
```

Its backups are kept under `better42-db/better42-db-<YYYYMMDDTHHMMSSZ>.sqlite.age`. In a volume of the project, the same database is `volume: data` and `path: b42.sqlite`, with `resources: {volumes: {data: {}}}`: the agent mounts the project's Docker volume (`keelson-<project>-<environment>-data`).

A backup run differs from a PostgreSQL one in its first steps:

1. Pulls the image the copy runs in (`postgres:17-alpine`, the image the agent already uses for PostgreSQL: the agent's binary is static and only needs an image to start from) unless the engine has it.
2. Runs `keelson-agent sqlite-snapshot` in a throwaway container: the agent's own binary mounted read-only as the entrypoint, the directory holding the file (or the volume) mounted at `/src`, the staging directory at `/out`, no network, as root so that it reads the file whatever its owner. It opens the file read-only and runs `VACUUM INTO`, a consistent copy of the database as one read transaction sees it, pages still in the write-ahead log (`-wal`) included, while the application keeps writing. Then it checks the copy with `PRAGMA integrity_check` and hands it to the agent's user (mode 0600).
3. A copy whose integrity check does not answer `ok` fails the run, and nothing is stored.

The rest is the same: encryption, the destinations, retention, alerts, the `backup` step of a deployment, `verify-key` (it reads the head of the stored file with the key; without the key the agent can only check that the stored object is there and of the size it wrote). `GET /v2/services/{ref}/live` answers the version of SQLite that read the file as `server_version`, the size of the file (without its log) and the image; it skips the integrity check.

The source is never written. A reader of a database in WAL mode needs its shared-memory index (`-shm`): when the application has closed the file and no index is left, SQLite creates an empty `-wal` and `-shm` beside it, and hands them to the owner of the database file, so the application opens them as before. The directory is mounted read-write for that reason only. The agent's unit needs no access to the file: the container reads it, which is why a file under `/var/lib/docker` works while the agent runs with `ProtectSystem=full`. When the agent's binary is replaced while it runs (an upgrade), a sqlite backup fails until the agent restarts: the container mounts the running executable.

### Restoring a SQLite file

The agent does not replace a file an application may hold open: the restore route answers `409`. To restore one by hand:

```sh
# 1. On a machine that holds the age secret key: decrypt and check the backup.
age -d -i key.txt better42-db-20261204T033000Z.sqlite.age > b42.sqlite
sqlite3 b42.sqlite 'PRAGMA integrity_check'          # ok

# 2. On the server: stop every container that uses the file, then keep the current file and its log aside.
cd /var/lib/docker/volumes/b42-api-data/_data
ts=$(date -u +%Y%m%dT%H%M%SZ)
sudo stat -c '%u:%g %a' b42.sqlite                     # the owner and mode to give the restored file
for f in b42.sqlite b42.sqlite-wal b42.sqlite-shm; do [ -e "$f" ] && sudo mv "$f" "$f.before-restore-$ts"; done

# 3. Put the restored file in place with the same owner and mode, then start the containers again.
sudo install -o UID -g GID -m MODE /path/to/b42.sqlite b42.sqlite
```

Never leave the old `-wal` or `-shm` beside the restored file: SQLite would apply the old log to it. Run a restore test from the dashboard first to know the backup is sound.

## Clone and password rotation

- `POST /v2/services/{ref}/clone` is meant to replace the data of a database with a copy of another database of the same engine, such as production's into staging, with a safety backup of the target first. Its body is `{from, backup?, identity?, confirm}`, `confirm` being the target's reference. This agent does not implement it yet: the route answers `unavailable`.
- `POST /v2/services/{ref}/rotate-password` (signed) gives a managed database's role a new password, generated and kept by the agent. The body is `{confirm}`, the database's reference. The answer lists the `stale` services that use the database: they read the new password when they are redeployed, so redeploy them at once.

## Proofs

A proof is a fact the agent saw once: a secret key that opened a backup (`key`), a restore test that passed (`restore`), a test notification that every channel answered (`alert`). `GET /v2/proofs` returns the latest of each kind and subject with its time, kept in the agent's database across restarts. The dashboard reads them to show what a server has proven; it stores none.

## Reading a database

| Route | Auth | Description |
|---|---|---|
| `GET /v2/services/{ref}/backups` | read token | The backups at the destination, newest first: `key`, `name`, `size_bytes`, `created_at`, `kind` (absent for scheduled and manual ones). Pass `key` back to restore. |
| `GET /v2/services/{ref}/live` | read token | What the server says, asked through a throwaway client container: `server_version`, `size_bytes`, `client_image`. For a sqlite database: the SQLite version, the size of the file and the image the check ran in. |
| `GET /v2/services/{ref}/runs` | read token | Backups, restores and clones, newest first, shaped like [job runs](./jobs.md#api). |
| `POST /v2/services/{ref}/backups` | signature | Back up now. Answers the run; `busy` during a restore or another backup. |
| `GET /v2/server/postgres` | read token | The platform PostgreSQL: its state, version, size, volume, network, port, memory, and its managed databases. |
| `GET /v2/proofs` | read token | The latest proofs. |

## Managed PostgreSQL

A managed database lives on the server's PostgreSQL: one container per server, with a role and a database per database service, both named after the service (`<project>-<service>`, with `-<environment>` outside production). You install nothing and invent no password.

The instance is the container `keelson-postgres`, with its data in the named volume `keelson-postgres-data` (never removed by the agent), `restart: unless-stopped`, a memory cap with server settings sized from it, and a health check. It is created when a project first needs it and brought back if it or Docker went down. A server that declares no managed database never gets one. Its settings are the server's, applied when the container is created:

```yaml
schema: 2
kind: server
server: node-a
platform:
  postgres: {version: 16, port: 5442, memory: 512m}
```

| Key | Default | Meaning |
|---|---|---|
| `version` | `16` | The PostgreSQL major version of the image. |
| `port` | `5442` | The loopback port, for services on the host network. |
| `memory` | `512m` | The memory cap of the container. |

How a service reaches it: with `uses: [{database: db, env: DATABASE_URL}]` the agent builds the URL for the service's network mode, and the instance is never published on a public interface.

| Service | Host in the URL |
|---|---|
| default or user-defined network | `keelson-postgres:5432`: the instance lives on the Docker network `keelson`, which the service joins |
| `network: host` | `127.0.0.1:<port>`: the instance is published on loopback only |

The superuser's password and each role's are generated by the agent, kept in files of mode 0600 under `<data-dir>/postgres`, and never put in a project file, the audit log, events, errors or a command line. A role's password reaches PostgreSQL as a SCRAM-SHA-256 verifier. The default destination of a managed database's backups is on the same disk as its data, so it protects against a mistake and not against losing the server: add an S3 destination for that.

Removing a database service stops managing it; it does not drop the data of the instance.

## Security notes

- The password reaches PostgreSQL as `PGPASSWORD` in the environment of a throwaway container that lives for seconds. It is part of the container's configuration, so it is visible in `docker inspect` to anyone who can use the Docker socket while the container exists: people who are root-equivalent already.
- Write access to the backup destination is write access to the database on restore. age gives confidentiality but no authenticity: anyone who can write to the directory or the bucket can put a file there that decrypts with a public key and carries any SQL `pg_restore` runs. Give the destination credentials to the agent only, do not share the bucket with other writers, and restore only a backup you know the agent made.
- The plaintext dump exists only in the staging directory, from the end of `pg_dump` to the end of encryption; a crash leaves it until the next start, which removes it.
- A local destination must be writable by the agent's unit. The installed unit has `ProtectSystem=full` and `ProtectHome=read-only`: a path under `/etc` or `/home` cannot be written, while `/var` can. Use something like `/var/backups/keelson`, or allow another path with a drop-in (`sudo systemctl edit keelson-agent` and `ReadWritePaths=/srv/backups`). Keep a copy off the server as well.
- S3 requests are signed with Signature Version 4 and always path-style (`endpoint/bucket/key`). Redirects are not followed, and an object is sent in one request, so a backup larger than 5 GiB after compression and encryption cannot be uploaded.
- Throwaway containers are removed with their anonymous volumes (the official `postgres` image declares a `VOLUME`); named volumes and bind mounts are never touched.

## Limits

PostgreSQL backs up and restores; SQLite backs up and is restore-tested, and is restored by hand. A server that needs a client certificate or a Unix socket is not reachable (the connection is TCP). Roles and grants are not part of a dump (`--no-owner --no-privileges`), so a read-only role of your own has to be granted again after a restore over a live database. One managed instance per server, no automatic major upgrade (dump, and restore into a new instance), and a memory cap but no CPU cap. A preview never gets a database: its template drops `uses`, so give it a scratch one by patching it back in. See [Limitations](../limitations.md).
