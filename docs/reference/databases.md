# Databases and backups

A database is a service of `kind: database`. The agent backs it up on a schedule, encrypted and verified, and restores a backup on request. A database is either **managed** (the agent creates the role and the database for it on the server's PostgreSQL) or **external** (a server that you run). Both get the same backups and the same guided restore.

Three engines are implemented, and each is backed up, restored, restore-tested and probed. **PostgreSQL** is restored into a new database or over the live one. **SQLite** (a database file) and **volume** (the files of a named [volume](#volumes) of the project) are restored over their files, with the services that use them stopped meanwhile. The other engines of the registry (`mysql`, `mariadb`, `mongodb`, `redis`, `clickhouse`) are reserved names, refused by the validator (`keelson-agent capabilities` lists them).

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
| `engine` | none, required | `postgres`, `sqlite` or `volume`. |
| `managed` | `false` | A postgres database on the platform PostgreSQL. A database is managed or has a `host`, not both. |
| `shared` | `false` | Marks a managed database as shared between projects. Accepted on a managed database only, and reported in its view. |
| `host`, `port`, `database`, `user`, `ssl_mode`, `version`, `network` | see above | An external postgres server. `database` and `user` are required. The password is the secret `password` of the `postgres/<name>` connection the service lists in `uses`, so a rotation needs no restart. |
| `volume`, `path` | none | For `sqlite`: either `path` relative inside `volume`, a volume declared in `resources.volumes` (`volume: data`, `path: app.db`), or `path` alone, the absolute path of the file on the server. An absolute `path` with `volume`, a relative one without, `..`, `:` and a file at the root of the server are refused. See [SQLite](#sqlite). For `volume`: `volume` alone, a volume of `resources.volumes`; `managed`, `host`, `port` and `path` are refused. See [Volumes](#volumes). |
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
| `recipients` | the server's `platform.backups.recipients` | The age X25519 public keys (`age1...`) the dump is encrypted to. A backup needs at least one, here or on the server, or it fails; only age X25519 keys are accepted. |
| `keep` | `14` | The newest N scheduled backups kept (at least 1). |
| `keep_days` | `0` | Also delete backups older than N days; `0` is off. |
| `keep_pre_deploy` | `5` | How many pre-deploy backups are kept, and as many pre-restore ones. |
| `timeout` | `30m` | How long a backup may take. |
| `alert_after`, `realert_after`, `catch_up`, `paused` | as for a [job](./jobs.md) | A backup is a scheduled run, with the same alerts (`job.failed`, `job.recovered`, `job.missed`). |
| `destinations` | the server's `platform.backups.destinations`, else the agent's `<data-dir>/backups` | Where a backup goes. Each entry is exactly one of `local: <absolute path>` or `connection: s3/<name>`. Without a destination the validator warns that backups stay in the agent's default directory, on the same disk as the data. |

Scheduled backups appear as runs of the database service: `GET /v2/services/{ref}/runs` lists them, and `POST /v2/services/{ref}/backups` backs up now.

A run does the following, in this order (a sqlite database and a volume differ in steps 1 to 3: see [SQLite](#sqlite) and [Volumes](#volumes)). The first failure ends it, and nothing is stored unless every check passed:

1. Reads the password, finds the client image (`postgres:<version>-alpine`, the server's major version when `version` is not set) and pulls it if the engine does not have it.
2. Runs `pg_dump --format=custom --compress=6 --no-owner --no-privileges` in a throwaway container on the database's Docker network, writing to a private staging directory `<data-dir>/backup-staging/<id>` (mode 0700).
3. Verifies the dump: a second container runs `pg_restore --list`, then `pg_restore -f /dev/null`, which reads all the data (a dump cut short still lists its first objects).
4. Encrypts the dump with age to every recipient, deletes the plaintext, stores `<db>/<db>-<YYYYMMDDTHHMMSSZ>.dump.age` (`.sqlite.age` for a sqlite database, `.tar.gz.age` for a volume) in each destination, then verifies the upload (the stored local file is hashed again, an S3 object is checked with a `HEAD`). A backup never replaces an existing object: when the key is taken, the run tries the key of the next second (ten keys at most) and says so.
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

Create a key pair with `age-keygen` on your own machine, give the public key (`age1...`) to the server (*Backups* on its *Settings* tab, or `platform.backups.recipients` in its file) and keep the secret key (`AGE-SECRET-KEY-1...`) somewhere that is not this server. The agent can write backups it cannot read, and a restore asks for the secret key each time. If you lose the secret key, the backups are unreadable. List several recipients to let several keys read them.

The server's key and destinations serve every database whose own `backups` name none; a database that lists its own uses only those. Changing the server's destinations moves where the next backups go, and where they are listed and restored from: earlier ones stay in the old place.

## Restore

`POST /v2/services/{ref}/restore` (signed) takes `{backup, identity, target?, overwrite?, confirm?}` and answers `202 {run_id, target}`. Follow the run in `GET /v2/services/{ref}/runs`.

- By default the backup is restored into a new database, `<database>_restore_<YYYYMMDD>`: the agent runs `CREATE DATABASE` through the `postgres` maintenance database (the role needs `CREATEDB`), then `pg_restore --exit-on-error --no-owner --no-privileges`. A `target` must match `^[A-Za-z_][A-Za-z0-9_]{0,62}$`. If it already exists the run fails before touching anything, and if `pg_restore` fails the new database is left as it is.
- Over the live database only with `target` equal to the configured database, `overwrite: true` and `confirm` equal to its name. It first takes a safety backup of kind `pre-restore`; if that fails, nothing is overwritten. Then it runs `pg_restore --clean --if-exists`, and holds exclusive locks for the whole of its transaction.
- The run fetches the object, decrypts it (a wrong key says so), restores from a read-only mount, and ends with a line of row counts to compare with the source.
- One restore per database at a time (`409`). A configuration reload does not cancel it; an agent restart marks it failed.
- A sqlite database and a volume are restored over their files only: see [Restoring a file or a volume](#restoring-a-file-or-a-volume).

`POST /v2/services/{ref}/verify-key` (signed) takes `{identity, backup?}` and answers `{ok: true, backup, backup_time}` or `{ok: false, reason}` with `reason` one of `wrong_key`, `not_age`, `no_backup`, `fetch_failed`: the key opens the first block of the newest scheduled backup (or the one named). A success is recorded as a proof.

`POST /v2/services/{ref}/restore-test` (signed) takes `{identity, backup?}` and answers `202 {test_id, backup}`. It restores the backup into a scratch database `<db>_rt_<8 hex>` on the same server, counts the rows of every table in the scratch and in the live database, and always drops the scratch. **Passed** means the restore completed without error, the restored database has at least one table, and it holds a row unless the live database has none. Differences between the two counts are reported, not judged (the backup is older). A pass is recorded as a proof. Results are read with `GET /v2/services/{ref}/restore-tests`; one test, restore or backup runs on a database at a time. For a sqlite database the backup is decrypted into the staging directory, checked with `PRAGMA integrity_check` and its tables counted there, then the tables of the live file are counted; the verdict is the same. For a volume the archive is decrypted and read to its end, and its number of files and their total size are compared with the volume's, reported as two entries of `tables`, `files` and `bytes`: it passes when the archive reads back and holds files, or the volume holds none. Nothing is written to the volume.

The age secret key is held in memory for one request and nowhere else: not logged, not stored, not in the audit log, not passed to a container.

## SQLite

A sqlite database is a file. It is either in a volume of the project (`volume` and a relative `path`) or anywhere on the server (an absolute `path` alone), such as the file of an application that keeps its data in a Docker named volume of its own:

```yaml
schema: 2
project: shop
services:
  db:
    kind: database
    engine: sqlite
    path: /var/lib/docker/volumes/shop-api-data/_data/shop.sqlite
    backups:
      schedule: "30 3 * * *"
      recipients: ["age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p"]
      keep: 14
      keep_days: 14
      destinations:
        - {local: /var/backups/keelson}
```

Its backups are kept under `shop-db/shop-db-<YYYYMMDDTHHMMSSZ>.sqlite.age`. In a volume of the project, the same database is `volume: data` and `path: shop.sqlite`, with `resources: {volumes: {data: {}}}`: the agent mounts the project's Docker volume (`keelson-<project>-<environment>-data`).

A backup run differs from a PostgreSQL one in its first steps:

1. Pulls the image the copy runs in (`postgres:17-alpine`, the image the agent already uses for PostgreSQL: the agent's binary is static and only needs an image to start from) unless the engine has it.
2. Runs `keelson-agent sqlite-snapshot` in a throwaway container: the agent's own binary mounted read-only as the entrypoint, the directory holding the file (or the volume) mounted at `/src`, the staging directory at `/out`, no network, as root so that it reads the file whatever its owner. It opens the file read-only and runs `VACUUM INTO`, a consistent copy of the database as one read transaction sees it, pages still in the write-ahead log (`-wal`) included, while the application keeps writing. Then it checks the copy with `PRAGMA integrity_check` and hands it to the agent's user (mode 0600).
3. A copy whose integrity check does not answer `ok` fails the run, and nothing is stored.

The rest is the same: encryption, the destinations, retention, alerts, the `backup` step of a deployment, `verify-key` (it reads the head of the stored file with the key; without the key the agent can only check that the stored object is there and of the size it wrote). `GET /v2/services/{ref}/live` answers the version of SQLite that read the file as `server_version`, the size of the file (without its log) and the image; it skips the integrity check. The files of an application that keeps more than one database, or uploads beside it, are what the [volume](#volumes) engine saves.

The source is never written. A reader of a database in WAL mode needs its shared-memory index (`-shm`): when the application has closed the file and no index is left, SQLite creates an empty `-wal` and `-shm` beside it, and hands them to the owner of the database file, so the application opens them as before. The directory is mounted read-write for that reason only. The agent's unit needs no access to the file: the container reads it, which is why a file under `/var/lib/docker` works while the agent runs with `ProtectSystem=full`. When the agent's binary is replaced while it runs (an upgrade), a sqlite backup fails until the agent restarts: the container mounts the running executable.

## Volumes

An application that keeps its data in a named volume (uploads, attachments, a SQLite file, its own storage format) is backed up by a database service of engine `volume` that names it:

```yaml
schema: 2
project: notes
services:
  app:
    kind: container
    image: ghcr.io/example/notes
    run: {strategy: replace, order: stop_first, port: 8080, volumes: ["data:/data"]}
  data-files:
    kind: database
    engine: volume
    volume: data
    backups:
      schedule: "30 3 * * *"
      recipients: ["age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p"]
      destinations:
        - {connection: s3/backups}
resources: {volumes: {data: {}}}
```

The volume of each environment is backed up separately, and everything said of [backups](#backups) applies: the schedule, encryption, destinations, retention, alerts, the `backup` step of a deployment and `verify-key`. The application keeps running during the backup.

A run starts `keelson-agent volume-snapshot` in a throwaway container: the agent's own binary as the entrypoint (in the image a sqlite backup uses), the volume mounted **read-only**, the staging directory at `/out`, no network, as root so that it reads every file whatever its owner. It writes a compressed tar, readable by the agent's user only, then reads it back to its end before it is encrypted.

- Modes, owners (uid and gid), symbolic links, hard links, modification times, empty directories and long names are kept. Sockets, pipes and devices are left out, and the output says which.
- A file that changes while it is read is cut or padded to the size it had when the read started, and one that vanishes is left out; both are counted in the output. Neither fails the backup, so a file an application rewrites in place may be torn in the copy.
- A SQLite database found in the volume, whatever its name, is stored as a consistent copy (as the [sqlite](#sqlite) engine makes it), without its `-wal`, `-shm` and `-journal` files. A database that stays locked fails the backup.
- Only SQLite gets that care. The files of a running PostgreSQL, MySQL or other database server are **not** a usable backup: give it its own database service or dump it from a job. The backup of a volume that holds a running PostgreSQL fails and says so; other servers are not recognised.
- The first backup of a volume needs free space for twice its size, since how well its files compress is not known yet; the following ones need 2.5 times the size of the last backup.

`GET /v2/services/{ref}/live` answers the size and the number of files (`size_bytes`, `files`). There is no table to browse: the explorer answers `409`.

## Restoring a file or a volume

`POST /v2/services/{ref}/restore` replaces the data of a sqlite database or a volume. There is nowhere else to restore it to, so the body is `{backup, identity, overwrite: true, confirm}`, `confirm` being the database's reference (`notes/data-files@production`), and `target` is left out. The dashboard's *Restore* sends this and names the services that will stop (`services` of the database in `GET /v2/databases`).

1. The backup is fetched, decrypted and read back. Nothing has changed yet.
2. A safety backup of kind `pre-restore` is taken of what is there now; if it fails, nothing is replaced. (There is none to take when the file or the volume does not exist yet.)
3. The running containers of the services of the same project and environment that mount the volume (or the directory holding the file) are stopped, each within its `stop_timeout`. Their deployments are refused (`busy`) until the restore is over. A restore is refused (`conflict`) when such a service is not running normally, or while a job that mounts the data is running.
4. A throwaway container extracts the archive into a temporary directory inside the volume, then swaps the old files for the new ones by renames. A sqlite file is replaced atomically and its old `-wal` and `-shm` are removed. Entries with an absolute path or `..`, hard links that point outside and writes through a symbolic link are refused.
5. The containers are started again, also when the restore failed: the old files are put back first. Only if they cannot be put back do the containers stay stopped, and the run says so.

An agent that dies in the middle finishes the job at its next start: it puts the files back in order and starts the containers it had stopped. The volume needs room for both copies for the duration, and a restore that would leave less than 256 MiB free on its disk stops there and changes nothing. A scheduled job that *starts* while a restore runs is not held back: pause the jobs that write the data first.

Symbolic links are restored as they were, so one with an absolute target means what it meant inside the application's container.

## Clone and password rotation

- `POST /v2/services/{ref}/clone` (signed) replaces the data of a database with a copy of another database of the same engine on this server, such as production's into staging. Its body is `{from, backup?, identity?, confirm}`, `confirm` being the target's reference. Without `backup` the source is copied as it is now; with `backup` (a key of one of the source's backups) and the age `identity`, that backup is copied. It is a restore over the live data of the target: the target needs a `backups` section, a safety backup is taken first, and for sqlite and volume the services that mount the target's files are stopped meanwhile. It refuses two engines that differ, a database with itself, and two databases that are the same data; a PostgreSQL dump of a newer major than the target's fails before anything changes. The run is listed under the target with the trigger `clone`. Roles and grants are not copied.
- `POST /v2/services/{ref}/rotate-password` (signed) gives a managed database's role a new password, generated and kept by the agent. The body is `{confirm}`, the database's reference. The answer lists the `stale` services that use the database: they read the new password when they are redeployed, so redeploy them at once.

## Proofs

A proof is a fact the agent saw once: a secret key that opened a backup (`key`), a restore test that passed (`restore`), a test notification that every channel answered (`alert`). `GET /v2/proofs` returns the latest of each kind and subject with its time, kept in the agent's database across restarts. The dashboard reads them to show what a server has proven; it stores none.

## Reading a database

| Route | Auth | Description |
|---|---|---|
| `GET /v2/services/{ref}/backups` | read token | The backups at the destination, newest first: `key`, `name`, `size_bytes`, `created_at`, `kind` (absent for scheduled and manual ones). Pass `key` back to restore. |
| `GET /v2/services/{ref}/live` | read token | What the server says, asked through a throwaway client container: `server_version`, `size_bytes`, `client_image`. For a sqlite database: the SQLite version, the size of the file and the image the check ran in. For a volume: `size_bytes`, `files` and the image; no version. |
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

## The server itself

A server's configuration and the secrets of its projects live on that server and nowhere else. *Backup of this server*, on its *Settings* tab, or the server file saves them on a schedule, with the key and to the destinations of `platform.backups`:

```yaml
platform:
  backups:
    recipients: [age1...]
    destinations: [{connection: s3/backups}]
    server: {schedule: "0 4 * * *", keep: 14}
```

**What is in it.** `server.yaml`, every project file, the secrets of every scope, the credentials of the connections, and the list of what served (service and version). It is a `tar.gz`, encrypted with age and stored as `_server/<server>-<YYYYMMDDTHHMMSSZ>.tar.gz.age`; several servers can share a bucket, and each prunes only its own.

**What is not.** Images (built or pulled again), the data of databases and volumes (they have their own backups), the deployment history and the generated environments, and what identifies the machine to a dashboard: its token, deploy secret and certificates. A new machine has its own.

The first backup is made as soon as it is turned on, which proves the key and the destination. A time missed while the agent was down is made up when it starts, a failed backup is tried again every hour, and a failure raises `job.failed` once a day until it works (`job.recovered`). The *System* tab says when a server has no such backup, when the last one failed, or when none leaves the machine.

**Putting a server on a new machine**

1. Install the agent on the machine and add it to the dashboard, as for any [new server](./servers.md).
2. Add the `s3` connection that holds the backups, and choose it in *Backups* on the *Settings* tab.
3. In *Backup of this server*, *Restore…* lists the backups of every server in that bucket. Choose one, paste the age secret key, and read what it changes: nothing is written yet. Then restore.
4. Follow the list it ends with: start the proxy, deploy the services (it says which version each ran), restore the databases from their own backups, and point the DNS records at the machine.

A restore replaces the server file and the projects the backup holds, and writes its secrets over the stored ones; a project the backup does not have stays. The files are checked together first, and an error refuses the whole restore. On a server that already has projects and a key, a backup of what is there is made before anything changes. Once the machine is in place, do not leave the old one running: both would run the same jobs.

The archive can also be read without Keelson: `age -d -i key.txt atlas-….tar.gz.age | tar tz`.

## Security notes

- The password reaches PostgreSQL as `PGPASSWORD` in the environment of a throwaway container that lives for seconds. It is part of the container's configuration, so it is visible in `docker inspect` to anyone who can use the Docker socket while the container exists: people who are root-equivalent already.
- Write access to the backup destination is write access to the database on restore. age gives confidentiality but no authenticity: anyone who can write to the directory or the bucket can put a file there that decrypts with a public key and carries any SQL `pg_restore` runs. Give the destination credentials to the agent only, do not share the bucket with other writers, and restore only a backup you know the agent made.
- The plaintext dump exists only in the staging directory, from the end of `pg_dump` to the end of encryption; a crash leaves it until the next start, which removes it.
- A local destination must be writable by the agent's unit. The installed unit has `ProtectSystem=full` and `ProtectHome=read-only`: a path under `/etc` or `/home` cannot be written, while `/var` can. Use something like `/var/backups/keelson`, or allow another path with a drop-in (`sudo systemctl edit keelson-agent` and `ReadWritePaths=/srv/backups`). Keep a copy off the server as well.
- S3 requests are signed with Signature Version 4 and always path-style (`endpoint/bucket/key`). Redirects are not followed, and an object is sent in one request, so a backup larger than 5 GiB after compression and encryption cannot be uploaded.
- Throwaway containers are removed with their anonymous volumes (the official `postgres` image declares a `VOLUME`); named volumes and bind mounts are never touched.

## Limits

A volume is copied while its application writes: only SQLite files in it are guaranteed consistent. A sqlite file or a volume is restored over itself only, and its services are stopped meanwhile. A clone stays on one server. A server that needs a client certificate or a Unix socket is not reachable (the connection is TCP). Roles and grants are not part of a dump (`--no-owner --no-privileges`), so a read-only role of your own has to be granted again after a restore over a live database. One managed instance per server, no automatic major upgrade (dump, and restore into a new instance), and a memory cap but no CPU cap. A preview never gets a database: its template drops `uses`, so give it a scratch one by patching it back in. See [Limitations](../limitations.md).
