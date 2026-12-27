# Databases and backups

Keelson backs up your databases on a schedule, encrypts and checks each copy, and restores it when you ask.

| Engine | What it backs up |
|---|---|
| `postgres` | A PostgreSQL that Keelson runs for you (**managed**), or your own |
| `mysql` | A MySQL 8.4 that Keelson runs for you |
| `sqlite` | One SQLite file |
| `volume` | All the files of a volume, such as uploads |

MongoDB, ClickHouse and a MySQL you run yourself are not supported yet. [Redis](#redis) runs as a container of your project.

## Adding one

**New service**, then *Database*: choose the engine, and tick the services that receive its address. It is created at once. A new project whose code uses PostgreSQL or MySQL gets one by itself, in the variables the code reads.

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
      - {database: db, env: DATABASE_URL}     # the application gets its address here
    before_activate:
      - {name: backup, backup: db}            # a copy before each new version
  db:
    kind: database
    engine: postgres
    managed: true
    backups:
      schedule: "40 3 * * *"
      timezone: Europe/Berlin
      keep: 14
```

**Your own PostgreSQL:** give its address instead of `managed`. Keelson only backs it up and restores it. It never creates or changes it.

```yaml
  db:
    kind: database
    engine: postgres
    host: 10.0.0.5
    database: shop
    user: shop
    uses: [{connection: postgres/shop-db}]   # holds the password
```

| Key | Default | Meaning |
|---|---|---|
| `engine` | required | `postgres`, `mysql`, `sqlite` or `volume`. |
| `managed` | `false` | Keelson runs it. Not with `host`. Required for `mysql`. |
| `shared` | `false` | Marks a managed database used by several projects. |
| `host`, `database`, `user` | | Your own PostgreSQL. All three are required. |
| `port` | `5432` | |
| `ssl_mode` | none | `disable`, `allow`, `prefer`, `require`, `verify-ca` or `verify-full`. |
| `version` | the server's | The major version of the client used. |
| `network` | `host` | The Docker network from which it is reached. |
| `volume`, `path` | | See [SQLite](#sqlite) and [Volumes](#volumes). |
| `backups` | none | Without it, nothing is backed up. |

## Managed PostgreSQL

One PostgreSQL runs per server, in the container `keelson-postgres`. Each database service gets its own database and its own user. You install nothing and choose no password.

- It is created when a project first needs it. Its data is in the volume `keelson-postgres-data`, which Keelson never removes.
- It is never open to the internet.
- Its settings apply when it is created:

```yaml
platform:
  postgres: {version: 16, port: 5442, memory: 512m}     # the defaults
```

`version` chooses the version of a new PostgreSQL only. One that has data keeps its version until you [upgrade it](#upgrading-it).

A service reaches it at `keelson-postgres:5432`, or `127.0.0.1:5442` on the host network. `DATABASE_URL` is right in both cases.

A migration in `before_activate` and a [job](./jobs.md) that use the database reach it the same way. In a project with [a network of its own](./deployments.md#a-network-of-its-own), PostgreSQL joins that network, and the project stays apart from the others.

Removing the service from the file does not delete its data.

A program that does not read a URL [receives each part](./configuration.md#uses) in its own variable.

### Updating it

PostgreSQL publishes fixes for each version every three months, such as 16.16 after 16.15. The server looks for them once a day. When there is one, the *Databases* page of the server says so: press **Update**.

1. The new release is downloaded and your databases are backed up, as usual at their destination. They answer meanwhile. A database without `backups` is not backed up.
2. The agent waits for the backups and deployments that run.
3. PostgreSQL restarts on the same data, at the same address and with the same passwords. Our test took 6 seconds. Your services need no deployment, but they must reconnect by themselves.

If a backup fails, nothing is changed. If the new release does not start, the one from before runs again.

The `memory` of the server file applies at that moment. The `port` does not: your services were given the one it has.

### Upgrading it

On the *Databases* page of the server, **Upgrade** moves every managed PostgreSQL database to a newer major version, 14 to 19.

1. The new version is tried on a copy, while your databases answer as usual. If the trial fails, it stops there. *Only try it on a copy* does this step alone.
2. The agent waits for the backups and deployments that run.
3. The databases stop answering. They are copied into a new volume, and the rows of every table are counted on both sides.
4. PostgreSQL starts on the new volume, at the same address and with the same passwords. Your services need no deployment, but they must reconnect by themselves.

The databases are away for two to three times as long as the trial took: 33 seconds for 1 GB on our test machine. If anything fails, or if the server restarts in the middle, PostgreSQL starts again on its old data.

The disk needs room for a second copy of the databases. The old data are kept until you press *Delete them*. Until then, *Go back* runs the old version again, without what was written since the upgrade: those data are kept too. You delete the old data before the next upgrade.

The new version is written in the server file for you. Backups of the older version can still be restored.

## Managed MySQL

```yaml
  db: {kind: database, engine: mysql, managed: true, backups: {schedule: "0 3 * * *"}}
```

It works like the managed PostgreSQL: one MySQL 8.4 per server, in the container `keelson-mysql`, with a database, a user and a password for each service. Its data is in the volume `keelson-mysql-data`. Backups, restores, copies, previews and the table explorer are the same.

```yaml
platform:
  mysql: {port: 3316, memory: 512m}     # the defaults; 384m at least
```

- A service reaches it at `keelson-mysql:3306`, or `127.0.0.1:3316` on the host network.
- The user and the database have the same name, such as `shop-db`. MySQL cuts the name of a user at 32 characters: a longer one ends with a code.
- MariaDB is not run. A `mariadb` found in a Compose file becomes this MySQL: check the few things that differ, such as `RETURNING` and sequences.
- A view that reads a table that is gone cannot be saved. It is left out of the backup, whose output names it.
- It is [updated](#updating-it) the same way, within version 8.4. Our test took 13 seconds. There is no button for another major version yet.

## Backups

**Two things to set**, on the server's *Settings* page:

1. a [key](#encryption), without which no backup is made;
2. a destination **outside the server**, such as an S3 bucket. The default is a folder on the same disk, which does not help if the server is lost.

For a bucket: *Settings*, *Connections*, *Add a connection*, `s3`. Paste the address your provider shows and the two halves of the key: the region and the bucket are read from the address (AWS, Cloudflare R2, Backblaze, Scaleway, Wasabi, OVHcloud, Hetzner). Keelson then writes, reads and deletes a test file from one of your servers. The key must be allowed to do all three. If that works, *Send their backups there* adds the bucket to every backup of those servers that stays on the disk, and to the databases you add later. A copy stays on the disk.

For a bucket you already have, the *Databases* page of a server says which backups stay on it, with a button to also send them to the bucket.

```yaml
backups:
  schedule: "0 3 * * *"
  destinations:
    - {connection: s3/backups}
    - {local: /var/backups/shop}
```

| Key | Default | Meaning |
|---|---|---|
| `schedule` | required | When: a cron, `@daily` or `@every 6h`. |
| `timezone` | `UTC` | |
| `recipients` | the server's | The public keys that can read the backups. |
| `destinations` | the server's | Where they go. Each one must succeed. |
| `keep` | `14` | How many scheduled backups to keep. |
| `keep_days` | `0` | Also delete those older than this. `0` is off. |
| `keep_pre_deploy` | `5` | How many copies made before a deployment to keep. The same for those made before a restore. |
| `timeout` | `30m` | |
| `alert_after`, `realert_after`, `catch_up`, `paused` | as for a [job](./jobs.md) | |

The newest backup is never deleted.

### What a backup does

1. Makes the copy, in a temporary container.
2. Reads it back entirely. A damaged copy is refused.
3. Encrypts it and deletes the readable one.
4. Sends it to each destination, and checks it arrived.
5. Deletes old backups.

If a step fails, nothing is stored and you get `job.failed`.

- One backup of a database runs at a time. Another waits, 10 minutes at most.
- There must be free space for 2.5 times the last backup.
- A backup before a deployment is reused if one was made in the last two minutes.
- An upload to S3 is tried three times. Above 5 GiB it goes in parts of 512 MiB, each tried three times. What an interrupted upload left on S3 is removed by the next large one, after a day.
- Users and their rights are not in a PostgreSQL backup.

### Encryption

1. Press **Make a key**, in *Settings, Backups* of the server or where a new project asks for one. Your browser makes it.
2. Keep the file it downloads, `keelson-backup-key.txt`, somewhere safe, **not on the server**. It is the secret key. Neither the server nor the dashboard has it.
3. Save. The server receives the public key only.

You can also paste the public key (`age1…`) of a pair made with `age-keygen` on your own computer. A post-quantum key (`age1pq1…`) works, but not together with one of the other kind.

The server can make backups and cannot read them. **If you lose the secret key, the backups are lost.** You can give several public keys.

If you change the destination, older backups stay in the old place.

## Restore

Pick the database on the console, or open its page. Press **Restore**, choose a backup and paste your secret key. The key is used once and never stored.

| Engine | Where it goes |
|---|---|
| PostgreSQL, MySQL | By default, a **new** database beside the live one. Compare, then decide. |
| The same, over the live one | Asks for its name. A safety backup is made first. The backup of a MySQL is first restored beside it: one that fails changes nothing. |
| SQLite, volume | Over the current files. The services that use them stop meanwhile. |

If a safety backup fails, nothing is replaced.

**Check that your backups work.** *Test restore* puts one into a temporary place, compares it with the live data, and deletes it. Do it once in a while. If the user of your own PostgreSQL may not create a database, the test runs in a temporary PostgreSQL container: you have no right to grant.

### Restoring a file or a volume

1. The backup is fetched, decrypted and read. Nothing has changed yet.
2. A safety backup of the current files is made.
3. The services that use the files stop, and their deployments wait.
4. The new files replace the old ones.
5. The services start again. If the restore failed, the old files are put back first.

If the agent stops in the middle, it finishes when it starts again. **Pause the jobs that write to these files before you begin.**

The volume needs room for both copies.

## SQLite

Give the file's place, in a volume of the project or anywhere on the server:

```yaml
  db:
    kind: database
    engine: sqlite
    volume: data                # a volume declared in resources.volumes
    path: app.db
    # or only: path: /var/lib/docker/volumes/shop-data/_data/app.db
    backups: {schedule: "30 3 * * *"}
```

The application keeps running, and the copy is always consistent. Your file is never written.

After the agent's program is replaced by hand, restart the agent, or these backups fail.

## Redis

**New service**, then *Redis*, adds one to a project: it starts at once, and the services you tick receive its address as `REDIS_URL` at their next deployment. A new project whose code uses Redis (ioredis, BullMQ, Celery, go-redis...) gets one by itself.

```yaml
network: private
services:
  web:
    kind: container
    build: {preset: node}
    run: {port: 3000}
    uses: [{service: redis, env: REDIS_URL}]     # redis://shop-redis:6379
  redis:
    kind: container
    image: redis:8-alpine
    run: {strategy: replace, order: stop_first, health: {exec: [redis-cli, ping]}, volumes: ["redis-data:/data"]}
resources: {volumes: {redis-data: {}}}
```

- It has no password. Only the containers of the project reach it, on [their own network](./deployments.md#a-network-of-its-own).
- It writes its data to the volume now and then, and when it stops. If the server loses power, the last minutes can be missing.
- To save it every night, [back up the volume](#volumes). The dashboard does it when the server has a backup key.
- Each [preview](./previews.md#its-own-redis) gets its own, empty.

`uses: service` works for any container of the project: [Uses](./configuration.md#uses).

## Volumes

Back up the files of an application, such as uploads:

```yaml
services:
  app:
    kind: container
    image: ghcr.io/example/notes
    run: {strategy: replace, order: stop_first, port: 8080, volumes: ["data:/data"]}
  data-files:
    kind: database
    engine: volume
    volume: data
    backups: {schedule: "30 3 * * *"}
resources: {volumes: {data: {}}}
```

- Owners, rights, dates and links are kept.
- SQLite files inside are copied properly.
- An application built without a Dockerfile writes in its own folder: `build.keep` puts those files [in a volume](./builds.md#files-to-keep).
- A file that changes during the copy may be cut. The log counts them.
- **Do not use it for the files of PostgreSQL, MySQL or another running database.** The copy would not be usable. Declare a database instead.
- The first backup needs free space for twice the size of the volume.

## Copy a database into another

*Clone from another database* replaces the data of a database with that of another one on the same server, such as production into staging. A safety backup of the target is made first. It works from live data or from a backup.

## New password

For a managed database: *Rotate password*. Then **redeploy at once** the services it lists, since they still have the old one.

## The server itself

Your settings and secrets exist only on the server. Turn on *Backup of this server* on its *Settings* page, or write:

```yaml
platform:
  backups:
    recipients: [age1...]
    destinations: [{connection: s3/backups}]
    server: {schedule: "0 4 * * *", keep: 14}
```

| In it | Not in it |
|---|---|
| The server's file, every project, all secrets, the connections, and which version of each service ran | Images, the data of databases and volumes, the history, and the identity of the machine |

**Putting a server on a new machine:**

1. Install the agent on the new machine and [add it](./servers.md).
2. Add the `s3` connection that holds the backups, and choose it in *Backups*.
3. In *Backup of this server*, press *Restore…*, choose a backup and paste your key. You see what will change before anything is written.
4. Follow the list: start the proxy, deploy the services, restore the databases, then change the DNS.

**Stop the old machine afterwards**, or both run the same jobs.

You can read the file without Keelson: `age -d -i key.txt server-….tar.gz.age | tar tz`.

### Trying it before you need it

*If this server was lost*, on the same page, tells you what would come back, by doing it. Press *Try it* and paste your key: the server cannot read its own backups, so nothing can run this without you.

| It tries | How |
|---|---|
| The configuration, the projects and the secrets | Opens the newest backup of this server and checks that an agent takes it. |
| Each database, SQLite file and volume of production | Restores its newest scheduled backup into a throwaway place, and compares it with what is live. |
| Each image that runs | Asks its registry whether it still has that version. An image built here is built again. |

Copies kept on the machine itself do not count: they would be lost with it. For each copy you see how old it is, which is what you would lose, and how long bringing it back took. What runs is not touched, but restoring uses the disk and the processor of the server for a while.

It does not start your services on the restored data: they would send emails and answer bots twice.

## Proofs

Keelson remembers what it has seen work: a key that opened a backup, a restore test that passed, a test message that arrived. The console uses them to say what has never been tried.

## Security

- **Protect the destination.** Somebody who can write there can plant a backup that harms you when you restore it. Give those credentials to nobody else.
- **A local destination must be writable by the agent.** `/var/backups/keelson` works. `/etc` and `/home` do not. To allow another folder, run `sudo systemctl edit keelson-agent` and add `ReadWritePaths=`.
- Passwords never appear in a file, a log or an answer. The one of a PostgreSQL or a MySQL is visible for a few seconds to whoever controls Docker.
- The connection to your own PostgreSQL is TCP. Client certificates are not supported.

## Routes

| Route | Auth | What it does |
|---|---|---|
| `GET /v2/services/{ref}/backups` | read | The backups: `key`, `name`, `size_bytes`, `created_at`, `kind`. |
| `POST /v2/services/{ref}/backups` | signed | Backs up now. |
| `GET /v2/services/{ref}/live` | read | The live database: version and size. |
| `GET /v2/services/{ref}/runs` | read | Its backups, restores and copies, like [job runs](./jobs.md#api). |
| `POST /v2/services/{ref}/restore` | signed | `{backup, identity, target?, overwrite?, confirm?}`. Over live data, `overwrite: true` and `confirm` are required. |
| `POST /v2/services/{ref}/verify-key` | signed | `{identity, backup?}`. Does this key open the backups? On failure, `reason` is `wrong_key`, `not_age`, `no_backup` or `fetch_failed`. |
| `POST /v2/services/{ref}/restore-test` | signed | `{identity, backup?}`. Tests a restore. |
| `GET /v2/services/{ref}/restore-tests` | read | The results. |
| `POST /v2/services/{ref}/clone` | signed | `{from, backup?, identity?, confirm}`. |
| `POST /v2/services/{ref}/rotate-password` | signed | `{confirm}`. Answers the services to redeploy. |
| `GET /v2/server/recovery-drill` | read | The drill that runs, else the last one: `running`, `ready`, `lines`. |
| `POST /v2/server/recovery-drill` | signed | `{identity}`. Starts a [recovery drill](#trying-it-before-you-need-it). |
| `GET /v2/server/postgres` | read | The managed PostgreSQL, the versions it can be upgraded to (`newer`), the upgrade that runs or the last one, and the data kept from before. `update_available` says a newer release of its version is out; `update` is the update that runs or the last one. |
| `POST /v2/server/postgres/update` | signed | Starts an [update](#updating-it) (`202`). No body. |
| `GET /v2/server/mysql`, `POST /v2/server/mysql/update` | read, signed | The same for the managed MySQL. |
| `POST /v2/server/postgres/upgrade` | signed | `{version, try_only?}`. Starts an [upgrade](#upgrading-it) (`202`), or only its trial. |
| `POST /v2/server/postgres/revert` | signed | `{version}`. Goes back to the data kept from before. |
| `DELETE /v2/server/postgres/previous` | signed | Deletes those data. |
| `GET /v2/proofs` | read | The latest proofs. |

`confirm` is the database's name for a PostgreSQL or MySQL restore. Everywhere else, it is its reference: `notes/data-files@production`.
