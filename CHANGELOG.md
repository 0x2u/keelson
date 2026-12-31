# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.0] - 2026-12-31

Update the dashboard, then the agents: a restart needs both.

### Added
- **Restart a server from the dashboard**, now or at a time you choose, such as 4 in the morning. The agent waits for the work under way, backs up the databases, restarts the machine, checks that every service is back, and tells you. It does not restart when a backup fails, and gives up rather than restart late ([how](docs/reference/servers.md#restarting-a-server)). On the *System* page of a server.
- Two notifications, on by default: `server.restarted` and `server.restart_failed`. A server whose file lists its events does not get them by itself: *Settings, Notifications* offers to turn them on.

## [1.3.0] - 2026-12-31

Update the dashboard, then the agents.

### Changed
- **Wide screens show more** (from 1800 px). Pages no longer leave the right of the screen empty: the live log is next to a service, the latest deployments and the state of the sites next to a project and the environments, the open alarms next to a server, what failed and what runs next beside the activity, and the deployments that failed beside the delivery numbers. *Monitoring* shows up to five panels side by side, and the log of a service takes the whole width.
- **Environments** shows a short version, and on a wide screen the commit it comes from, when it was deployed and by whom.
- *Failed requests*, on the *Monitoring* page, lists what each site served when no request failed.

### Fixed
- **Builds no longer fill the disk.** On recent versions of Docker, each build of an image could leave one or two gigabytes that nothing removed, although the log said *removed untagged images*. The agent now removes them whole, and keeps the steps the next build reuses. What earlier builds left goes too, with the first build once it is a week old.
- **Updating the dashboard removes its old images.** The version before stays, to go back to.

## [1.2.1] - 2026-12-29

Both fixes are in the agent: update the dashboard, then the agents.

### Fixed
- **A preview no longer deletes the images production can roll back to.** Deploying one environment removed the older images of the others that share its image, and only kept the version each was serving. Every environment now keeps its last `run.keep_images` versions.
- **The visits say why there are none** when the agent cannot read the access log, instead of *No visit yet*. This happens when Caddy runs in a container and writes to a path that the server does not have.

## [1.2.0] - 2026-12-28

Update the dashboard, then the agents: the visits need both. An agent in 1.0 keeps working without them.

### Added
- **The visits of a service in its log.** Choose *Output*, *Visits* or *Both*, on the service, in the console and on the *Monitoring* page: who asks for which page, with the answer and its duration, even when the service writes nothing. Keelson's own checks are left out. It needs the server's [`access_log`](docs/reference/proxy.md) and an agent of this version.
- **A pull request shows its preview**, next to the CI checks: deploying, online with a link to it, or failed. Nothing to set up with the GitHub App ([how](docs/reference/previews.md#good-to-know)).

## [1.1.0] - 2026-12-28

Only the dashboard changes: agents in 1.0 are enough.

### Added
- **A *Monitoring* page**, with nothing to set up. The live log of all your services as one, which services and sites are up, the open alarms, the last deployments, the failed requests, the jobs and backups, and the charts of every server. *Customize* adds the log or the charts of one service, and moves, widens or removes panels. Each account has its own page ([how](docs/dashboard.md#monitoring)).

## [1.0.0] - 2026-12-27

The first stable version. **From now on, updating inside 1.x never asks you to change a file, a script or an alert** ([the promise](docs/stability.md)).

**Coming from 0.9:** press *Update* in *Settings, About*, then update the agents in *Servers*. Your files and your data are kept. There is no downgrade: a copy of the dashboard's data is made before the update.

What 1.0 brings since 0.9, in short. Each release candidate below has the details.

- **A project from its code, with nothing to write.** Paste a repository: Keelson finds the language, builds it without a Dockerfile (Node.js, Python, Go, PHP and Laravel, static sites), and gives it the database, the Redis and the secrets it needs ([how](docs/reference/builds.md#what-is-recognised)).
- **MySQL** next to PostgreSQL, both with backups, restores, copies and security releases from a button ([how](docs/reference/databases.md#managed-mysql)).
- **Backups you can trust.** For databases, volumes and the server itself: encrypted, sent to an S3 bucket in three pastes, and tested by a real restore ([how](docs/reference/databases.md#backups)).
- **Each pull request gets its own copy of the site**, removed when it is closed ([how](docs/reference/previews.md)).
- **A new console** where every service is run from one page, with its log, its deployments and its alarms.
- **Several people**: accounts with roles, single sign-on, and approvals by more than one person ([how](docs/accounts.md)).
- **Told when it matters**: a server that is gone, a disk that will be full, a new critical vulnerability, by Telegram, Slack or mail.
- Replicas and load balancing, public status pages, image updates that take themselves.

## [1.0.0-rc.13] - 2026-12-27

### Fixed
- **A pull request gets its preview when the project has a database or a job.** The dashboard asked the preview for every service of production, and the agent refused (*the environment has no service db*). The agent now lists what a preview deploys. *New preview* asks for one version, the same for every service. Update the agents along with the dashboard.
- **A preview can have a service that is not built from your code**, such as a Redis or a ready-made image. The preview of a pull request was refused as soon as there was one (*a source goes with the commit it holds*). Update the agents.

## [1.0.0-rc.12] - 2026-12-27

### Fixed
- **Pull requests get their previews.** The dashboard gave the agent the name of the preview where it expects the number of the pull request, so opening, updating or closing a pull request did nothing (*the pull request is a number*). It was found on the first real pull request. Update the dashboard.
- **A preview never listens on a port of production.** The preview of a service with `run.network: host` was given the ports of production: it failed, or took the port the next deployment of production needed. It now has [a network of its own](docs/reference/previews.md#what-a-preview-does-not-get). Update the agents before you add previews to such a service.
- **The agent no longer warns about its own secret files.** Each start of a normal install logged *secret file is accessible by other users; chmod 600 it*. Following that advice kept the agent from starting.

## [1.0.0-rc.11] - 2026-12-27

### Added
- **The managed PostgreSQL and MySQL take their security releases, with a button.** They stayed on the release they were created with, such as 16.15 when 16.16 is out. The *Databases* page of a server now says when there is a newer one. *Update* backs your databases up, then restarts on it in some seconds; if it does not start, the one from before does ([how](docs/reference/databases.md#updating-it)). Update the agents.
- **A database is looked after from the console.** Its panel now tests a restore, restores, and lists the last backups, with how the last test ended. Its page is no longer needed for that.

### Changed
- **The pages of a service are under its name in the panel**: *Overview*, *Logs*, *Metrics*, *Configuration*, and *Backups* and *Data* for a database. They replace the small *Open* at the top right; the name opens the page too.
- *Test restore* is at the top of a database's page, beside *Restore*.

### Fixed
- **A backup of an up-to-date PostgreSQL can be tested and restored anywhere.** The restore test failed with `pg_attver` when the server had the PostgreSQL release of November 2026 and the image of the backup tools was older. The agent now pulls that image again when it is behind the server, and backups already made pass the test. Update the agents.
- **A restore that fails says why.** It showed the statement that failed, not the error.

## [1.0.0-rc.10] - 2026-12-27

### Added
- **An S3 bucket in three pastes.** Paste its address and the two halves of its key: the region and the bucket are read from the address, and your servers are already ticked ([how](docs/reference/databases.md#backups)).
- **The *Test* button works on an S3 bucket.** A server writes, reads and deletes a small file in it, and the answer names the field to look at. It runs by itself when you add the bucket. Update the agents along with the dashboard.
- **Your backups leave the server in one click.** When you add a bucket, *Send their backups there* adds it to every backup that stays on the disk of your servers, and to the databases you add later. For a bucket you already have, the *Databases* page of a server and the bell say which backups stay on it, with the button.

### Fixed
- **A connection can be given to a server that the dashboard reaches directly.** *Settings, Connections* only offered the servers that connect out, so an S3 bucket or a bot could not be sent to the others.
- **A restore test works on your own PostgreSQL, whatever the rights of its user.** It failed with *permission denied to create database*. The backup is now restored in a temporary container when the user may not create a database. Update the agent.

## [1.0.0-rc.9] - 2026-12-27

### Added
- **MySQL, with nothing to set up.** A new project whose code or Compose file uses MySQL or MariaDB gets a managed MySQL 8.4, with nightly backups, restores, copies, previews and the table explorer, like PostgreSQL. In a project: *New service*, *Database*, *MySQL on the platform* ([how](docs/reference/databases.md#managed-mysql)). Update the agents along with the dashboard.
- **The address of a database arrives where the code looks for it.** A new project finds the variables, such as `DB_HOST`, `DB_USER` and `DB_PASSWORD`, and no longer asks you for them. It also gives SQLAlchemy the driver your code uses. In a project file: `uses: [{database: db, env: {host: DB_HOST, ...}}]` ([how](docs/reference/configuration.md#uses)).
- **A new database is linked to your services as you add it.** *New service*, *Database* asks which ones receive `DATABASE_URL`, and creates it at once.
- **The key of your backups, in one click.** *Make a key* makes it in your browser and downloads the secret half: no `age-keygen` to install. Nobody else has it, so keep that file ([how](docs/reference/databases.md#encryption)).
- **The secrets that only have to be random are made for you.** `JWT_SECRET`, `SESSION_SECRET`, `SECRET_KEY`, `NEXTAUTH_SECRET` and the like get a value when you create a project, instead of being missing from its first deployment ([how](docs/reference/environment.md#declaring-and-setting-secrets)).
- **Laravel, Symfony and PHP, without a Dockerfile.** Keelson recognises them, builds them with their extensions and their Vite assets, and serves them. A Laravel project gets its database, its migrations, its `APP_KEY`, its workers, and keeps its uploads ([how](docs/reference/builds.md#build-presets)). Update the agents along with the dashboard.
- **Bun, with nothing to set up.** A repository with a `bun.lock`, or whose start script calls `bun`, is installed, built and started with Bun: Elysia, Hono, `Bun.serve`, a Vite site ([how](docs/reference/builds.md#build-presets)). Update the agents along with the dashboard.

### Fixed
- **The keys that `age-keygen` makes since age 1.4 are accepted.** They are post-quantum (`age1pq1…`), and Keelson refused them. Update the agents along with the dashboard.
- **A new project that uses a database starts at the first try.** Its first deployment ended *blocked*, because the database did not exist yet. A deployment now creates it.
- **You can restore over a live managed database from the dashboard.** Its name has a dash, which the dashboard refused.
- **A repository whose compose file only runs a database is read.** The new project had the database and not the application. Tools such as Adminer or Mailpit are left out.
- **A job receives the address of the services it uses**, such as `REDIS_URL`.

## [1.0.0-rc.8] - 2026-12-26

### Added
- **What an application writes survives its deployments.** A new project finds the SQLite file and the upload folders in the code, and keeps them in a volume, with a nightly backup when the server has a backup key. Nothing to change in the application. In a project file: `build.keep` ([how](docs/reference/builds.md#files-to-keep)). Update the agents along with the dashboard: an older agent refuses the key.
- **Redis in one click.** *New service*, then *Redis*: it starts, keeps its data, and your services receive its address as `REDIS_URL`. A new project whose code uses Redis gets one by itself, and each preview has its own ([how](docs/reference/databases.md#redis)). Update the agents along with the dashboard.
- **A service can receive the address of another one** of its project: `uses: [{service: api, env: API_URL}]`, or its host and its port ([how](docs/reference/configuration.md#uses)).

### Fixed
- **Pull requests of a project with a ready-made image have their preview.** When a service was built from the code and another ran an image such as Redis, the preview was refused.
- **A new project reads `SERVER_PORT`, `APP_PORT` and the like** to know the port of an application, and no longer builds from a `Dockerfile` made only to work in, which starts nothing.
- **A long warning about a project file stays in its box** while you create a project. It ran out of the page.

## [1.0.0-rc.7] - 2026-12-26

### Added
- **The right click works on every page**, not only on the console. On a service, a job, a database, a deployment, a server or a project, wherever it is shown: its actions, its settings, its pages, what to copy, and *Open in a new tab*. On any other line, such as a route: its buttons. Shift gives the menu of the browser ([how](docs/dashboard.md#find-your-way)).
- **Run a script of your repository**, in Python, Node.js or Go, with no Dockerfile. A new project recognises it and asks when it runs: all the time, at set times or when you start it. Each push can build the next version, each run keeps its output, and you can roll back ([how](docs/reference/jobs.md#a-script-of-your-repository)). Update the agents along with the dashboard: an older agent refuses a job with a `build`.
- **A new project from a repository deploys at once.** You no longer have to press *Deploy latest* after creating it. What only a release tag deploys still waits for its tag.
- **Python and Go deploy without a Dockerfile.** Two new presets, `python` and `go`. A new project recognises FastAPI, Flask, Django, Streamlit, Gradio, a plain script or bot, and Go programs, and writes how each is installed and started: uv, Poetry, Pipenv or pip, uvicorn or gunicorn, the migrations of Django ([how](docs/reference/builds.md#build-presets)). Update the agents along with the dashboard.
- **More frameworks deploy without a Dockerfile.** A new project now recognises Nuxt, SvelteKit, React Router, Remix, Astro with a server, Angular and TanStack Start, and writes how each is built and started ([list](docs/reference/builds.md#what-is-recognised)).
- **Monorepos.** The services of a pnpm, npm, yarn or Turborepo monorepo are built from its root, with the lockfile they share. The packages they only import are not proposed as services.

### Changed
- **The *Containers* page of a server is now *Services***, and lists what stays up. Jobs are no longer in it: they have their own page. Where services are counted, jobs are counted apart.
- **A health check accepts a redirect** (3xx) when no status is asked: a home page that sends to a login or to a language works.

### Fixed
- **A simple API no longer fails its first deployment.** A new project asked every Node.js server for its home page, which an API often does not have. It now reads the port and the health page in the code, and checks that the port is open when there is no such page. An API without a `start` script starts too.
- **A bot built with a preset was shown as unhealthy.** Its image asked for a web page that a bot does not have.
- **A service is no longer shown as down, with an alarm, during its first deployment.** When that deployment fails, the message says so instead of "its container is gone".
- **A program that ends by itself says what to do.** Deployed as a container, a script that did its work failed with "exited with code 0". The message now says to make it a job.
- **"Rolled back to" shows the short version** in the list of deployments, instead of a long image name over the next columns.
- **SvelteKit, React Router and Remix were taken for static sites** by a new project, and their first deployment failed. A Vite project whose `start` script runs a server was too.

## [1.0.0-rc.6] - 2026-12-26

### Added
- **A right click on the console opens a menu.** On a service: its actions, its address, its variables, routes and project file, and its pages. On a server, a project, an alarm, the services you ticked or the empty part of the list: what goes with it. The **…** of the panel, the `m` key and a long press open it too ([how](docs/dashboard.md#console)).
- **Upgrade the managed PostgreSQL to a new major version.** One button, on the *Databases* page of the server. The new version is tried on a copy first, while everything runs, then the databases are moved and every table is compared. If anything fails, they start again as they were. The old data stay until you delete them, and you can go back ([how](docs/reference/databases.md#upgrading-it)).

### Fixed
- **Escape in a dialog of the console closes the dialog only.** It also unticked the services you had picked.
- **The managed PostgreSQL starts in version 18 and later.** On a new server with `platform.postgres.version: 18`, its container restarted in a loop.
- **Another `platform.postgres.version` in the server file no longer stops the databases** when their container has to be made again: PostgreSQL keeps the version of its data.

## [1.0.0-rc.5] - 2026-12-26

### Added
- **Each preview has a database of its own.** A service that uses a managed PostgreSQL gets a new, empty one in every pull request, and its migrations run on it. It is deleted with the preview, and never holds anything of production. To keep previews without one, write `uses: []` in the template ([how](docs/reference/previews.md#its-own-database)).
- **Backups larger than 5 GiB go to S3.** They are sent in parts, and a part that fails is sent again alone.

## [1.0.0-rc.4] - 2026-12-26

### Added
- **Your sites are checked from outside.** Each minute, another of your servers, or the dashboard, visits every domain the way a visitor does. A broken DNS record, a closed port, a refused certificate or an error is told after three minutes, once, and again when the site is back. There is nothing to set up. *Routes* shows the last visit of each domain, *Needs attention* and the status pages count the outages. Update the agents along with the dashboard ([how](docs/reference/notifications.md#a-site-visitors-cannot-reach)).
- **A new version that gives errors to your visitors is rolled back.** After the switch, and at each step of a canary, the agent reads what the proxy answers them. Five server errors or more, 10 % of the requests or more and twice the share of the hour before send the traffic back. It needs the proxy's access log, not Prometheus, and there is nothing to set ([how](docs/reference/deployments.md#the-soak)).
- **Alerts you miss are one click away.** A server whose events were chosen by hand never got the ones added since. *Settings, Notifications* now names them, and *Turn them on* adds them.
- **Each new project has a network of its own.** The containers of one project can no longer reach those of another: `network: private` in the project file, which the dashboard writes for you. Older projects keep running as they are, and the *Review* of their *Configuration* tab has a button that moves them at the next deployment of each service ([how](docs/reference/deployments.md#a-network-of-its-own)).
- **A migration is tried on a copy of your database first.** If it fails on your data, the deployment stops there and the database is untouched. The dashboard sets it up for the migrations of a new project, and the *Review* has a button for the others: `rehearse: true` on the step ([how](docs/reference/deployments.md#trying-a-migration-first)).
- **Know what you would lose with a server.** *If this server was lost*, on its *Settings* page, restores every backup kept elsewhere into a throwaway place and tells you what comes back, how old it is and how long it took. One button and your key ([how](docs/reference/databases.md#trying-it-before-you-need-it)).

### Fixed
- **A migration reaches the managed PostgreSQL.** A step that runs around the activation, and a job, received the address of the database without being on its network, so the name `keelson-postgres` was not found.
- **A project that was never deployed can be deleted.** The agent answered *not found* because it had no container to stop.
- **Images you pulled or tagged yourself stay.** After a deployment, the agent also removed the unused images of the same repository that it never deployed.
- **Deleting a project removes what it says.** *Delete them* for the volumes answered *unavailable*, and the stopped containers stayed on the server.
- **The first deployment of a managed database waits for PostgreSQL to be installed**, instead of failing with *another operation is running*.
- **A service on the host network receives an address of the managed PostgreSQL that it can reach** (`127.0.0.1:5442`), and so do its migrations and jobs.
- **A backup can be restored into a new, empty database**, the case of a server that was lost. The safety backup taken first failed because there was nothing to save, and so did the backup before a first migration. A database that is empty although it has backups still fails, and says so.

## [1.0.0-rc.3] - 2026-12-26

### Fixed
- **The GitHub Action works again.** It declared an input named `app` but read `service`, so every deployment stopped with *service is required*. The input is now `service`: `project/service`, or `project/service@environment` ([how](docs/github-action.md)).

### Documentation
- The README and every page are rewritten: shorter, with the step or the answer first and the details in the reference. *Everyday tasks* is new, and the screenshots are in dark mode.
- The documentation site looks like the dashboard, and its home page starts from what you want to do.

## [1.0.0-rc.2] - 2026-12-26

### Fixed
- **The notification settings of a server are shown however its file is written.** With `thresholds: {disk_percent: 85}`, or another short form the agent accepts, *Settings, Notifications* said that the settings could not be shown, and the channels and rules could only be changed in the configuration editor.

## [1.0.0-rc.1] - 2026-12-25

What is meant to become 1.0: project and server files, the HTTP API and the command line now have a compatibility promise ([Stability](docs/stability.md)). Update the agents along with the dashboard: most of what follows needs both.

### Added
- **Replicas and load balancing.** `replicas: 3` runs several containers of a service on its server and shares the visitors between them: to the least busy, in turn, or always the same one with a cookie. Deployments replace them all together, restarts go through them a few at a time, and one that dies or stops answering gets no more visitors until it answers again: the service is then *Degraded* and `service.degraded` says so. The service's page, logs and metrics show each replica ([how](docs/reference/deployments.md#replicas)).
- **Accounts.** *Settings, Accounts* lets others sign in, each with a role (viewer, deployer, admin), the projects they see, and their own password, second factor and sessions. The logs say who did what ([how](docs/accounts.md)).
- **Single sign-on.** Accounts can sign in with an OpenID Connect provider (Google, Microsoft Entra, Okta, Keycloak), as another way in or as the only one. The owner's password always works.
- **Approvals by several people.** With `gate: manual`, `approvals: 2` asks for two different people and `self_approval: false` for somebody other than who asked ([how](docs/reference/deployments.md#gates-concurrency-and-approvals)).
- **A backup key for the whole server.** `platform.backups`, or *Backups* on a server's *Settings* tab, gives the age key and the destinations of every database whose own `backups` name none. The forms that add a database ask for a key when the server has none, and a file whose backups have no key gets a warning ([how](docs/reference/databases.md#encryption)).
- **Backups of application volumes.** A `database` service of engine `volume` saves the files of a named volume like any database: scheduled, encrypted, verified, restore-tested. A container whose volume nothing backs up says so and adds it in one action, and templates with data include it when the server already has a backup key ([how](docs/reference/databases.md#volumes)).
- **Restore a SQLite file or a volume from the dashboard or the API.** A safety backup is taken, the services that use the files are stopped, the files are swapped, and the services start again, also when it fails.
- **Clone a database.** Replace a PostgreSQL, SQLite or volume database with a copy of another of the same engine on the server.
- **Image updates that take themselves.** A container run from an image of a registry takes new builds, patch or minor versions on its own with `on.image_update`, inside a time window and after a minimum age if you say so, never a later major version. Each is an ordinary deployment with its health gate and automatic rollback; an update that failed or that you went back from is not tried again. Turn it on from the *Images* tab or the service's settings ([how](docs/reference/deployments.md#automatic-image-updates)).
- **A vulnerable image can be refused at deployment.** With `run.vulnerabilities.block` (`critical` or `high`), also in the service's rollout settings, the agent scans the image before anything starts and fails the deployment if it has a vulnerability that a newer package fixes; the version that serves keeps serving. Rollbacks are never refused. What does not apply can be accepted with a reason and an end date, in the file or with *Accept* on the *Images* tab. It needs 5 GiB of free disk ([how](docs/reference/security.md#refusing-vulnerable-images)).
- **Rotate a server's credentials from the dashboard.** *Rotate credentials*, on a server's *Settings* tab, gives it a new token, deploy secret and client certificate or connection credential, without a login on the server. The old ones stop working only once the new ones are proven, and an interrupted rotation is finished or undone.
- **Revoke all access after a suspected leak.** *Settings, Security* signs every other session out, revokes every API token, drops pending sign-ins and unused enrolment codes, then rotates the servers one by one. `scripts/revoke-access.ts` does the first part from the command line.
- **The agent renews its server certificate**, 90 days before it ends, and *Needs attention* warns 60 days before a certificate between the dashboard and a server ends.
- **A password in front of a site.** A route takes `access.basic_auth`: user names, each with a project secret that holds its password, and path prefixes left open for health checks and webhooks. *Password protection* in the route form of a project's *Routes* tab sets it up. A route whose password has no value is closed, never open, and a changed password is served within seconds with no deployment. It needs Caddy 2.8 or later ([how](docs/reference/proxy.md#password-protection)).
- **Timeouts, flushing and upload limits per route.** `proxy: {dial_timeout, read_timeout, write_timeout, flush_interval, max_body}` on a route tunes how the proxy talks to what answers it ([how](docs/reference/proxy.md#proxy-tuning)).
- **A Telegram bot is added from its token alone.** Paste it, press *Start* on the bot (or write in the group or topic), choose the chat: it gets a test message and the connection is added. The fields by hand are under *Advanced*.
- **Alerts by mail.** An `smtp` connection with `to` is a notification channel: plain text, over STARTTLS or TLS with the certificate verified.
- **Alerts to Slack with one address.** A `slack_webhook` connection takes an incoming webhook's URL and nothing else.
- **Put an item of *Needs attention* aside** until it changes, or for a day, a week or 30 days. It comes back if it gets worse.
- **Pending updates and restarts of a server.** The *System* tab says which package updates wait (security ones apart where the distribution tells) and whether a restart is needed, on Debian, Ubuntu, Fedora, RHEL, Arch and Alpine, with the command to run.
- **Network, restarts and deployment durations in Prometheus.** `GET /v2/metrics` now has bytes received and sent and restarts per service, a histogram of deployment durations and how long the last backup took.
- **Grafana dashboards.** Two provisionable dashboards, for servers and delivery, in `docs/examples/grafana`.
- **The build cache can be limited, and the disk cleaned up.** `platform.retention.build_cache` keeps the cache under a size; *Clean up* removes unused cache and images Keelson built, never volumes.
- **A backup of the server itself.** Its configuration files, project files and secrets are kept encrypted in the same places as the backups of its databases, nightly or at the press of *Back up now* on its *Settings* tab, and restored on another machine from the dashboard, which lists what is left to do ([how](docs/reference/databases.md#the-server-itself)).
- **Know when the disk will be full.** From how the disk filled over the last week, the *System* tab says in how many days it is full, *Needs attention* and the `disk.filling` event warn a week ahead, and `keelson_host_disk_full_timestamp_seconds` gives it to Prometheus. A server that has a channel for alerts gets this one without changing its file.
- **Public status pages.** *Settings, Status pages* publishes at `/status/<name>` the services you choose, under the names you give them: up or down, 30 days, the incidents and a message of yours. Nothing else is shown, not the server nor the project, and it is served by the dashboard, so it still answers when the server does not ([how](docs/dashboard.md#status-pages)).
- **Search every log of a service.** The *Logs* tab searches the container that serves and every past one at once, by text, level and period. The API has it as `GET /v2/services/{ref}/logs/search` and assistants as `keelson_search_logs`.
- **Told when a server is gone.** The dashboard looks at every server each minute, and when one has not answered for 3 minutes another one tells its own channels: `server.unreachable`, then `server.recovered`. On by default for a server that has channels; it takes two servers ([how](docs/reference/notifications.md#a-server-that-is-gone)).
- **Automatic copies of the dashboard's own data.** *Settings, Backup* has one of your servers keep them, every day, 6 hours or hour: encrypted with that server's backup key and stored where its backups go ([how](docs/hosting.md#what-to-back-up)).
- **API tokens limited to projects.** A `read` or `deploy` token can be held to the projects you choose, so that a CI job sees and deploys its own and nothing else of the server.
- **Told of a new critical vulnerability in an image that runs.** With the image scan on, `image.vulnerable` says once per service which critical vulnerability an update fixes, not the ones the service accepts.
- **Alerts open the page they are about.** *Settings, Notifications*, then *Add links*, and each message of a server ends with a link to the deployment, the service or the project it names (`notifications.dashboard_url`; [how](docs/reference/notifications.md)).
- **Commits by their name.** The console, the history of a service, a deployment and *Activity* show the title of the commit, told by the push or read from GitHub, and who or what started each change: a push, changed files, a person, the name of a token.
- **A push that deployed nothing is said.** It is under *Needs attention* with the reason and *Deploy it*, until something newer is deployed. So is a build another server made that failed.
- **A review of each project's setup.** Its *Configuration* tab lists what the file leaves out, with what to write: a database without backups or saved on its own disk, a volume nothing saves, a port open to everyone, a container that reaches the host, no health check, no memory limit, nobody told. Also `GET /v2/projects/{project}/review` and `keelson_review_project` ([how](docs/dashboard.md#the-review-of-a-project)).

### Changed
- **Static sites are compressed and never shown stale.** Their files go out in zstd or gzip. Those that are not immutable now say `Cache-Control: public, max-age=0, must-revalidate`, so a browser shows a deployment at the next page instead of keeping the old one as long as it likes, and a file a deployment does not change is not downloaded again. The versioned directories of Next.js, Astro and SvelteKit are immutable without being declared. A `Cache-Control` in the route's `headers` still wins ([how](docs/reference/proxy.md#files-static-and-files-services)).
- Requests to a container that restarts, or that is replaced in place on a fixed port, wait up to 10 seconds for it instead of failing at once with a `502`.
- **The first page is a console.** It used to show figures; it is now where the fleet is run from. Every service is a line under its server; the one you pick has its controls (deploy, roll back, promote, restart, stop), the deployment under way and its live log beside it, with the alarms and the operations below. Several services can be restarted, started or stopped at once, and everything has a key. The figures of the last 24 hours are on *Delivery* ([how](docs/dashboard.md#console)).
- **A new look.** An instrument rather than a report: grey while all is well, a colour and a shape for what is not, dense tables, the title and the actions of a page always at the top, and a status line at the foot of every page with the servers, the alarms and what is under way. The sidebar follows where you are: inside a project, a server or the settings it shows that one's pages, all of them, with a switch to another. The theme follows your system unless you choose light or dark; the accent colours and the backdrop of *Settings, Appearance* are gone.
- **A push during a build waits for it** when the service builds on another server; it was refused and lost. Only the newest commit waits.
- **Signing in brings you to the page you asked for**, and a link opened from a chat or a mail no longer asks a signed-in person to sign in again.
- *Operations*, on the console, lists the last changes of the services however old they are, where your last visit ended, and one line for a build made on another server and the deployment it becomes.
- The first steps no longer vanish with the first project: what is left of them, alerts first, stays over the console until it is done or hidden.
- A service page no longer offers the server that only builds it as if it were another environment.
- *Add a connection* starts at Telegram where a bot fits, rather than at the first type of the alphabet.
- Testing a `telegram`, `slack_webhook` or `smtp` connection sends a message.
- A notification refused for good (HTTP 4xx, SMTP 5xx) is no longer tried three times.
- Rolling back a service whose image tag was rebuilt goes back to the image that served, by digest.

### Fixed
- **A deployment no longer cuts the WebSockets of every other site** of the server. Any change of a route closed them all; they now go on, and those of the deployed service last until its old container stops.
- **A page open during a deployment no longer loses its scripts and styles.** The proxy answers for the versioned files of the version before: from the old container until it stops, and from the last versions on disk for a static site.
- After a `stop_first` deployment that failed late and went back to the version before, the service is no longer recorded under the container of the version that failed: its log, *Restart* and *Stop* reach the one that serves.
- Fields side by side in a form line up.
- A single-page application no longer has browsers keep its index for a year under the path of a script that does not exist, when that path is declared immutable.
- Downloads and event streams under way are cut an hour after a change of the routes, not five minutes.
- **New databases were given nightly backups that could only fail.** *New service*, a project made from a repository and the examples wrote backups without a key, and a backup is only kept encrypted. If a database of yours has never been backed up, give its server a key.
- A database the agent does not create (external, SQLite) no longer stays in *Needs attention* as never deployed.
- A restore no longer counts as the database's last successful backup in the metrics.
- The backups form no longer says that backups without a key are stored unencrypted, nor that 7 are kept by default: they fail, and 14 are.
- *Needs attention* and the search name a connection once (`s3/offsite`, not `s3/s3/offsite`).
- The live log and the live readings follow the service to its new container after a deployment, instead of stopping with the old one.
- On a phone, the *Images* tab no longer runs past the edge of the screen.
- The health check about vulnerable images names an image deployed by digest by its tag.
- The example `prometheus.yml` keeps the `job` label of scheduled jobs.
- The dashboard's image no longer carries its source files and tests.

### Security
- The live streams of a revoked session now end instead of running until the page is closed.

## [0.9.0] - 2026-12-25

### Added
- **A new interface, Graphite.** All the navigation is in one sidebar: the pages of the fleet, your servers and your projects with their state, and under the one you are in, its own pages. Every page starts simple and goes deeper on demand: Home says what needs you, then your projects and servers in a line each, with the figures of the day in a fold; a service has its essentials on *Overview* and the rest on *Metrics* and *Logs*; a project lists its services, each with what its container takes, its logs and restart or stop at hand, and opens on its pipeline; pages used less often are under *More*. On a phone the pages are in a dock at the bottom. *Settings, Appearance* has the theme, the accent (blue, purple, pink or graphite) and the backdrop. No address changed.
- **Updates of the images a server runs.** *Look for updates*, on the *Images* tab of a server, turns on `platform.image_updates`: once a day the agent asks the registry of every image that runs whether its tag was built again or a later version has a tag of the same form (`1.29-alpine`, then `1.31-alpine`), and lists a later major version apart. It tells you with the new event `image.outdated`, at most once a week for an image, and changes nothing. Private registries use the login the server already has. `GET /v2/system/image-updates` is the API, `keelson_image_outdated` the metric. It needs an updated agent ([how](docs/reference/servers.md#image-updates)).
- **Known vulnerabilities of the images a server runs.** *Scan the images*, on the new *Images* tab of a server, turns on `platform.image_scan`: the agent scans the image of every running container with Trivy when it first sees it and then every day, and the tab says which images to update and what that fixes. A critical vulnerability with a fix shows in the machine's health and in *Needs attention*. It only reports, and is off until you ask. The scanner is pinned by digest, never gets the Docker socket, and has no network while it reads an image ([how](docs/reference/security.md#image-scanning)). `GET /v2/system/images` is the API, `keelson_image_vulnerabilities` the metric. It needs 5 GiB of free disk and an updated agent.
- **A GitHub App that calls an old address is noticed and repaired.** The App keeps the webhook address the dashboard had when it was created: after a move to another domain, pushes stopped deploying with no sign of it. *Settings, Integrations* now says *Pushes do not reach this dashboard* and *Send them here* changes the address on GitHub, with the same webhook secret.
- **The log of a container is kept when a deployment replaces it.** It used to go away with the container, and with it what the previous version said before it was replaced, or why a new one failed. The agent now copies it, compressed, to its data directory first, and *Past logs*, on the *Logs* tab of a service, opens and searches it. Logs stay for `platform.retention.logs` (30 days by default), at most 50 per service and environment. `GET /v2/services/{ref}/logs/past` is the API. It starts once the server's agent is updated.
- **Requests, errors and latency of every site in Prometheus.** `GET /v2/metrics` now has `keelson_http_requests_total`, `keelson_http_request_duration_seconds` (a histogram) and `keelson_http_response_bytes_total` per host, counted from the proxy's access log with nothing to add to the application, and `keelson_service_cpu_cores` and `keelson_service_memory_bytes` per service. The example alert rules gain three: too many errors, slow answers, access log not read.

### Fixed
- **The alerts on the errors of a site can be chosen.** The dashboard's list of events lacked `traffic.errors` and `traffic.recovered`: choosing the events of a server or a project left them out, and stopped them without a word. If you chose yours, open the alert rules and tick them.
- **The log of a deployment follows its newest line.** It stayed where it was and every new line had to be scrolled to. It now stays at the bottom while the deployment runs, stops following when you scroll up, and follows again when you go back down or press *Jump to latest*. Steps no longer fold while you read them and the log keeps its place when the deployment ends. Colour codes written by build tools are no longer shown as `[32m`, and a long log opens faster.
- The live logs of a container no longer stop following once they hold 5,000 lines.
- The SSH check of the machine's health no longer answers *Cannot tell* because one file of `sshd_config.d` is readable by root only (cloud images and hardening files often are). A value found in a file the agent can read stands; what only an unreadable file could decide is said as not known.

### Security
- **A session that was signed out or revoked can no longer read pages.** Its cookie was refused when a page was loaded, but not when moving between two pages inside the dashboard, so whoever held a copy of the cookie could go on reading until it expired, up to 30 days. Changes were always refused. The same gap let a session that still owes a second factor (`KEELSON_REQUIRE_2FA`) read pages, and download a copy of the dashboard's data.
- The agent is built with Go 1.27.5, which fixes four vulnerabilities of the standard library the agent calls (among them GO-2026-7038, memory use of `encoding/json`).

## [0.8.0] - 2026-12-06

### Added
- **A new Home.** The day in five figures (requests, server errors, p95, deployments, services live, each hour by hour), *Needs attention*, every application with its domain, version and day of traffic, a card per server with its load, memory and disk over the day and its security in two lines, and the recent activity.
- **A health check of the machine, security first.** The agent answers `GET /v2/system/health` (read only; what an unprivileged agent cannot read is unknown, never fine), shown on the *System* tab of a server and in *Needs attention*. It looks first at what the internet can reach: ports Docker publishes past ufw (a database there is critical), databases and control ports on a public address, UDP services that can amplify an attack, other open ports, and containers that hold the Docker socket, run privileged or share the machine's processes. SSH only counts root signing in with a password; the firewall is weighed by what it would protect; matters of taste are notes, not problems.

### Fixed
- **A new project from an image now deploys.** *Create* on a template or an image wrote the file and stopped: the project page said *Not run yet* and the first thing to do was to find *Deploy* and type a tag, although the README and the getting-started page said the deployment starts. Creating a project now starts the first deployment of its production container services that come from a registry, each by the tag its file names. A service that builds from a commit, a database, one that is switched off and anything already deployed are left alone, and a deployment that cannot start never fails the creation: the project page says why.

### Security
- The documentation toolchain (VitePress, `docs/`) is moved to Vite 6.4 and esbuild 0.25 through an override: VitePress 1.6 asks for Vite 5, a line without fixes for the nine open advisories (dev server file access and path traversal, cross-origin requests, launch-editor). They concerned `vitepress dev` only, not the published site, and no package of the dashboard, the MCP server or the agent was affected (`pnpm audit` and `govulncheck` report nothing).
- The dashboard image upgrades the operating system packages published since its base image (libpam, zlib, libzstd) and no longer carries npm, whose own copy of `tar` scanners flag. A scan of the image finds no fixable high or critical vulnerability.
- Dependabot now also watches `docs/`.

## [0.7.1] - 2026-12-06

### Fixed
- **`curl ... | sudo sh` no longer stops half way.** From v0.7.0 on, `install.sh` run from a pipe could end with `Syntax error: end of file unexpected` after the containers had started: the script had grown past what the shell reads at once, and `docker compose` read the rest from the same input. The script is now read whole before it runs. Running it from a file was not affected. If you installed or updated with v0.7.0 from a pipe, run it again from a file, or with v0.7.1.
- **Routes' `headers` now reach a 404 of a static site.** Since v0.6.0 the headers of a route are applied when the response is written, which a file server that answers 404 never does, so a missing page went out without the `nosniff` and cache headers of its site. The error answers of a vhost with headers now carry them too (the same for an upstream that fails).

## [0.7.0] - 2026-12-06

### Added
- **Update an agent in one click.** *Servers → Update* offers **Update to vX.Y.Z** for a server whose agent can update itself, directly reached or connected out, and the Servers page offers **Update N servers**, which goes one server at a time and stops at the first failure. The dashboard sends the agent it carries, the agent checks its SHA-256, platform and version (only forward), and a root systemd unit (`keelson-agent-update.path`, installed by `keelson-agent install`) installs it the way `install --upgrade` does, with the same automatic return to the previous version when the new one does not answer. `GET /v2/server/update` and `PUT /v2/server/update` are the API, `keelson-agent apply-update` is the root side. An agent installed before this release needs one last update the usual way (the command, or the SSH wizard), which installs the updater; after that it is one click. A busy server (a build, a backup) is not updated unless you say so.
- **Use this machine, in one click.** On a fresh install the home page offers **Use this machine as a server**: the host's updater (installed by `install.sh`, as root with systemd) installs the agent on the machine that runs the dashboard and connects it, with no command to type. The request is validated on the host (a single-use code, nothing else is read), refused when an agent is already there, and its progress and log are shown. *Add server* still offers the one-command way for other machines.
- **Enable the proxy, in one click.** A server's *Proxy* tab offers **Enable the proxy**: the agent starts a Caddy container it owns (host network, certificates by itself, restarts with the machine) and writes `platform.proxy`, with no manual `docker run`. It is idempotent, repairs a stopped container, leaves an unmanaged Caddy alone, and fails with a one-sentence cause (ports 80 and 443 in use, image not pulled...). `POST /v2/server/proxy/enable` and `GET /v2/server/proxy/status` are the API; errors carry a `reason`. The agent now adds or removes `platform.proxy` without a restart.
- **A documentation site**, built with VitePress from `docs/` and published to GitHub Pages at <https://0x2u.github.io/keelson/>, with search and a Getting started that follows the new first-run path. The README and Getting started were rewritten for someone who has just found the project.
- **Pick a commit to deploy instead of typing its hash.** The Deploy dialog of a service built from a GitHub repository opens on the latest commit of the branch and lists the ten latest (message, author, age); choosing another is one click. The explanation of a tag and a digest is plainer. Pasting a hash still works, and is the way when the repository cannot be read.
- **HTTPS with no DNS and no flag.** A fresh `install.sh` on a machine with a public IPv4 address serves the dashboard over HTTPS at `<a-b-c-d>.sslip.io` (a public DNS service that answers with the address in the name), so the first link is already `https://` and servers can connect to it; the certificate comes with no DNS to set up. It says what to open when ports 80 or 443 are not reachable and keeps the loopback address working. `--domain NAME` serves your own name, `--private` keeps the old loopback-only behaviour, and a machine with no public address, or with 80, 443 or 2019 in use, falls back to it. A later run never changes how an installed dashboard is served. Testing hooks: `KEELSON_PUBLIC_IP`, `KEELSON_TLS_INTERNAL`.
- **One Caddy per machine.** In HTTPS mode the Caddy of the install is the one the Keelson agent drives: *Use this machine* writes the dashboard's own route (the project `keelson`) before the agent takes the proxy over, so the dashboard never goes dark, and the agent of this machine connects over the loopback address, which does not depend on the public name.
- **Settings, Address.** Move the dashboard to a domain of your own: type the name, the page shows the DNS record to create and checks it reaches this machine, then the host switches and goes back to the old address by itself if the new one does not answer.
- **A name for a service with no domain.** On a generated address the domain field of *From an image* and of templates offers `<service>-<project>.<a-b-c-d>.sslip.io` in one click: HTTPS, nothing to set up.
- **A public repository with no GitHub App.** *New project, From a repository* takes `owner/repo` or a github.com address (with a branch, tag or commit) and reads it without any connection, spending as few of GitHub's 60 anonymous requests an hour as it can and saying what to do when the repository is private or the limit is used up. The agent downloads the source from `codeload.github.com` with no credential: a source has a token or is marked public, never both and never neither, and a public one is accepted for that host only. Such a project is deployed from its service page (*Deploy latest*); *Connect GitHub* makes every push deploy.
- **Templates.** *New project, Start from a template*: Uptime Kuma, Vaultwarden, Memos, Actual Budget, nginx and whoami, each from one pinned image with its data in a volume, checked to start and answer on its health path. See [Templates](docs/templates.md).
- Settings → About: when the dashboard updates in one click, the manual *back up first* step is gone (the updater already copies the database) and the last step points to Servers → Update.

### Fixed
- *Use this machine* on a dashboard served at a public address made the agent of the same machine download itself and connect through that public address (the install script the dashboard serves has it baked in), which needs the machine to reach its own public IP and a valid certificate. The host helper now points the installer at the loopback address, as documented, so the agent depends on neither and keeps its connection when the address changes.
- The end of `install.sh` no longer says to back up by hand before updating when the one-click update is set up.
- `keelson-agent install` and `install --upgrade` on a directly reached server asked the agent for `/v1/health`, which answers 401: the install reported that the agent did not come up, and an upgrade went back to the previous version. It asks `/v2/health`.

## [0.6.0] - 2026-12-05

### Added
- **More of a project without YAML.** On a project's page:
  - **Routes**: add, edit or remove a route from the Routes tab (hosts, a service or an ordered list of files services, a redirect or an upstream address, path rules, headers, certificate, allowed addresses), in the project's routes or an environment's own. The Live stage of a pipeline opens the routes of its service.
  - **Jobs**: a pencil on each job edits its schedule, its action (an HTTP request with a bearer from a secret or from a service's variable, a command in a container or on the server, a database backup), its time limit and retries.
  - **Backups**: a pencil on each database edits its backups (schedule, retention, age recipients, local or S3 destinations).
  - **New service**: add a container (from an image or built here), a static site, a job or a database to the project's file.

  As with the pipeline forms, only what changed is written, by path, so the rest of the file keeps its comments.
- The Live stage shows the hosts of a route whose `upstream` is a port the service publishes (`run.publish`) instead of "No route". The agent gives those ports in the service's plan (`rollout.published`).
- **Traffic of the apps.** With `platform.proxy.access_log`, the agent reads the access log Caddy writes (across its rolls and the agent's restarts) and keeps, per host and minute, the requests, the answers by status class, the bytes and the latency (p50, p95, p99): 48 hours by minute, 30 days by hour, with the latest 5xx answers. A service's page has a Traffic section and a server a Traffic tab (1h, 24h, 7d, 30d); `GET /v2/traffic` gives it. New events `traffic.errors` and `traffic.recovered`, when a host answers 5% or more of its requests over 5 minutes with a 5xx (`thresholds.traffic_error_percent`, `traffic_min_requests`). See [the proxy](docs/reference/proxy.md#platformproxy) for the directory to mount.
- **A database's data, read-only.** A database's page has a Data section: the version, size, connections and long queries (or SQLite's pages), the tables with their rows and sizes, and the rows of a table a page at a time, with a filter on one column. It is read in a read-only transaction with a 5 s timeout (SQLite: a read-only file). Columns that look like secrets (password, token, key, hash, card...) are hidden; revealing them needs the unlock when step-up is on. Each read is audited, with the table and the filter's column but not its value. The rows need the deploy secret and are not part of the operator API.

### Changed
- **A project built on another server keeps one file.** When a service builds elsewhere (`build.on`), both servers hold the project's file and the builder builds from its own copy. A save on either one (an editor, a form, a restore, the API or the MCP) now writes the same file to the other when the two were the same before, and says so when the other copy already differed. A build is refused, before anything starts, when the two copies differ, instead of building from the other recipe.
- The overview is calmer: a project's card shows the versions of its applications (two at most) and counts its databases and jobs instead of listing each, and Needs attention says a service once. Cards have rounder corners and a hair of depth.

### Fixed
- **Changing how a running container is reached no longer cuts its route.** After a change of the file that moves a service to another network or port, the agent looked for the running container where the *new* file said, found nothing, and took its route out of the proxy until the next deployment switched (about 12 seconds of errors on a production site when it left the host network). The running container now keeps serving where it is until it is replaced.
- A change of a project's file is no longer reported as a drift of the proxy (`proxy.drifted`, "The proxy's live configuration differs from what Keelson generates"): the live configuration is compared with what the agent applied last.
- The dashboard image's health check asks the port and address the dashboard listens on (`PORT`, `HOSTNAME`), not a fixed `127.0.0.1:3000`, which on a host-network server could be another app's.
- **A build no longer throws away another service's build cache.** After a build, the agent removed every untagged image that was there before it, so building one project emptied the cache of the next (a dependency install rebuilt from scratch). Each service now keeps the stages its latest build left or reused; what an earlier build of the same service left and this one did not use goes, and an untagged image no service claims goes after 7 days.
- A route's `headers` replace the same headers sent by the app behind it (an `upstream` or a service) instead of going out twice.
- Caddy's own log no longer gets a line for each of the agent's reads of its configuration (thousands a day); a reload lets the connections of the replaced configuration finish for 5 minutes, then closes them, instead of keeping old instances alive as long as a stream lasts.
- The agent logs the reads that went well at DEBUG: its journal at INFO keeps the writes, the refusals, the failures and the slow answers.
- The output of steps no longer hides the values of variables that are public by convention (`NODE_ENV=[redacted]` now reads `NODE_ENV=production`; `NEXT_PUBLIC_*`, `PORT`, `HOSTNAME`...).
- The sentence at the top of a running deployment follows its roll out: once the traffic moved, it says that the new version serves and is watched, and which one is kept to go back to (during a canary, the share each gets). It said the previous version kept serving until the end.

## [0.5.0] - 2026-12-05

### Added
- **Edit a service's pipeline without YAML.** On a project's page, a pencil on the Trigger, Build and Roll out stages opens a form that starts from what the file says (an empty field is the default):
  - **Trigger**: a push and its branches and paths, a change of the folder (static and files services), a manual approval. When the environment has its own triggers, the form edits those, and says that they apply to every service of it.
  - **Build**: the image of a container pulled from a registry; for one the agent builds, the preset or the Dockerfile, the memory, the CPUs, the network and the time limit.
  - **Roll out**: blue/green or replace and its order, the health check path, how long the new version is watched and how long the old one is kept.
  - **Steps** before the build, before and after the new version serves: added, reordered, removed and edited (a command in a container or on the server, an HTTP request, a database backup). What a step sets beyond the form (a time limit, secrets, retries) is kept.

  The footer lists the changes before saving. A save writes only what changed, by path, so the rest of the file keeps its comments, as a new version of the file that Configuration can put back. A form warns when the environment patches the keys it edits.
- **Watch a container's roll out live.** The Roll out job of a deployment's page shows the previous and the new container side by side (state, port, share of the traffic), the health checks as they pass, the canary steps, the drain and the soak with their progress, and every transition with its time, including the way back on a rollback. The agent records it on the deployment as it happens (`rollout` in `GET /v2/deployments/{id}`) and sends `deployment.updated` at each transition, and at most every 2 seconds while it waits. Deployments made before this show nothing new.

### Fixed
- A service's triggers, as the dashboard, the API and the MCP server show them, are the ones that deploy it: an environment's `on` overrides the service's, as the agent already applied it. They showed the service's own.

## [0.4.0] - 2026-12-05

### Added
- **A project's page shows the pipeline of each service.** Each service built or rolled out gets one card per environment. The card shows the stages a version goes through, side by side, as the file sets them up:
  - **Trigger**: what starts a deployment.
  - **Build** or **Pull**: where it runs, the Dockerfile or preset, the memory, CPU and network.
  - **Transfer**: only for `build.on`.
  - **Roll out**: the steps before and after, blue/green or replace, the health check, how long the new version is watched.
  - **Live**: the hosts.

  Each stage ends with its last run (status, duration), which opens that job on the deployment's page. The project's jobs and databases are listed below the cards with their schedules and backups. A server that only builds the project says so and links to the server that runs it.
- **Edit in the file** opens the project's file at the service (`?line=` on the Configuration tab).
- The agent's service view has a `plan`, the same pipeline for the API and the MCP server: the build block, the steps of each phase with what they do, and the roll out with the defaults that apply.

### Removed
- The grid of service cards with one row per environment on a project's page: the pipelines replace it.

## [0.3.2] - 2026-12-04

### Fixed
- **An image built by hand on the server is deployed as it is, for real this time.** The 0.3.1 fix looked for an image without a repository digest, but Docker's containerd image store gives one to every image, built locally or not, so `better42/api` (`b42-api:local`) still failed with *pull access denied*. The agent now pulls as before, and when Docker Hub answers that it has no such image (a 404, asked without credentials) and the engine has an image of that name, it deploys that one and says so in the log. Any other failed pull (a registry that does not answer, a private registry that refuses) still fails the deployment.

## [0.3.1] - 2026-12-04

### Fixed
- A deployment that names nothing to deploy deploys what the project file names (the tag of its image, the head of its branch, its directory), as the agent and the MCP tool say. The dashboard's operator API refused it with *Say what to deploy*, which also stopped deploying a database service. A service built on another server (`build.on`) still needs a commit.
- **The dashboard missed every deployment that started or ended after it loaded a server.** The agent wrote them to its event stream as `deployment.<status>` with a few fields, while the contract (and the dashboard) expects `deployment.created`, `deployment.updated` and `deployment.finished` with the deployment as the lists show it. The Overview, the project pages and the counts of deployments and failures kept what they had read at the last connection: a failed deployment could show as running, and *Failures, 24 h* stay at 0. The agent now sends the contract's events, before it wakes whoever waits for the deployment.
- **What no event tells now reaches the dashboard within 30 seconds**: a service's health, a job's run. The dashboard reads the services and the deployments of each server again at the pace it already read the system, and tells the pages only when something changed.
- **An image built by hand on the server is deployed as it is.** A container service whose image no registry gave (built with `docker build`, loaded with `docker load`, such as an adopted container's `name:local`) failed with *pull access denied*: the agent pulled every tag it had not built itself. An image on the engine without a repository digest is now used without a pull; an image a registry gave is still pulled again, since its tag may have moved.
- A deployment started from the MCP server or the command line is shown as *MCP* or *Command line*, not *Mcp* or *Cli*.

## [0.3.0] - 2026-12-04

### Added
- **The whole pipeline of a deployment on its page.** A deployment's page shows its jobs side by side: **Build**, **Transfer** (for a service that builds on another server with `build.on`) and **Roll out**, each with the server it ran on, its status and its duration, then the steps and the log of the job chosen. A commit built on another server is one page, reached by the id of either deployment or of the handoff; the header names the commit, the push that started it and the total time.
- **The transfer has a log.** The dashboard writes down what it does between the build and the deployment: the build it asked for, the size and SHA-256 of the image the builder sends, how far it got every 10 seconds and how fast, the import on the serving server, the deployment asked of it, a wait while another deployment runs, and why it stopped.

### Fixed
- A project opens on the server that runs its services, not on a server that only builds it (`build.on`), which showed it empty.
- The log of a deployment could stay empty in development mode, and the line that ends a deployment was filed under *Before the first step*; it is now *Outcome*, and the last step's lines stay open.

## [0.2.0] - 2026-12-04

### Added
- **Update the dashboard in one click**: when the host runs the updater, *Settings → About* offers **Update to vX.Y.Z** beside *Update available*. The dashboard container stays as hardened as before (no Docker socket): it writes a request file into a folder it shares with the host (`DIR/run`, `KEELSON_RUN_DIR` in the container), and a systemd path unit that `install.sh` installs runs `update.sh` as root. The host does not trust the request: it takes only a `vX.Y.Z` version, refuses a version that is not strictly newer than the pinned one (no downgrade) and a `latest` pin, downloads that release's `install.sh` (which copies the database first, pulls and waits for the dashboard to be healthy) and, when the update fails or the new version is not healthy, **rolls back by itself**: the database copy of that run is restored and the previous version comes back. The dashboard accepts only the latest release it has itself found, asks for the unlock, audits the request and shows the progress across the restart (`update-status.json`). Existing installs enable it by re-running the install command once. `update.sh` ships with each release; shellcheck, 489 shell checks (`deploy/tests`) and a real Docker smoke (an update, a refused downgrade and a rolled-back update) run in CI. See [Upgrading](docs/hosting.md#one-click-update).
- **Publish a folder when its files change** (`on: {watch: true}`): a `static` or `files` service of a project with `source.dir` is published again when the files it takes change in that directory and then settle for 10 seconds. A release or an extension dropped on the server goes live without a manual deployment; nothing is published when the files are already what serves, and a failed publication is not retried until the files change again. The `.git` directory of a source is never published.
- **Adoption in place**: adopting an observed container now makes Keelson manage it as it runs, with no stop, recreate or rename: status, logs, statistics, start, stop, restart, `enabled: false` and routes act on it at once. The service's first deployment replaces it like any version that serves, and a failed first deployment puts it back under its own name. The adopted version is no rollback target once a deployment replaced it. The dashboard adopts into production only (the agent already refused other environments).
- **Backups of SQLite databases**: a `database` service of engine `sqlite` is now backed up like a PostgreSQL one (schedule, age encryption, local and S3 destinations, retention, alerts, `backup` steps, restore tests). The agent copies the file with SQLite's `VACUUM INTO` while the application keeps writing (the write-ahead log included), checks the copy with `PRAGMA integrity_check`, and stores it as `<db>-<time>.sqlite.age`; the copy runs in a throwaway container that mounts the agent's own binary and the file's directory, so the agent needs no access to the file itself. The file is either `path` inside the project's `volume` (relative) or, new, an absolute `path` on the server alone (such as a file in another application's Docker volume). A restore over the file is not implemented: the documentation gives the steps by hand. The validator now refuses an absolute `path` with `volume`, a relative one without, and `..`.

### Changed
- **BREAKING: the v2 model.** Keelson is now organised in *projects* of *services*, and nothing of the previous model is kept: there is no migration and no compatibility layer.
  - A **project** is one file, `projects.d/<project>.yaml`, with `schema: 2`. Its **services** have a kind (`container`, `static`, `files`, `job`, `database`), its **environments** (production, staging, one preview per pull request) live in the same file and may sit on other servers, and it declares its **routes**, **secrets** and **connections**. The machine has its own file, `server.yaml` (platform, connections, notifications). `keelson-agent config validate` and the JSON Schemas in `docs/json-schema/` check them, and `keelson-agent capabilities` lists what the schema can express and what the agent runs.
  - Deployments are steps around a service (`before_build`, `build`, `before_activate`, `activate`, `verify`, `after_activate`, `publish`) with health gate, soak, canary and metric gates for containers, versioned directories for static and files services, a manual gate, rollback and promotion without a rebuild.
  - Connections (`telegram/ops`, `s3/backups`...) keep their secret half write-only on the server; secrets have scopes (server, project, environment, service) and a service that needs a redeployment is shown as stale.
  - The agent API is `/v2` (typed, paginated, with ETags, idempotency keys and server-sent events), its TypeScript client is generated from the Go types, and the dashboard serves an operator API under `/api/v1` with `kst_` tokens scoped `read`, `deploy` or `config`. The MCP server reads both.
  - The dashboard is rebuilt around it: a Home matrix of projects and environments with what needs attention in place, a service page with Overview and Configuration, a deployment page, a System tab per server and a notification bell.
  - **Removed**: the apps file (`apps.yaml`) and `config migrate`, the `/v1` API, the nginx driver (Caddy only), pipelines (they became deployment steps), the Pipelines tab and the previous dashboard.
- **Longer sessions.** A session now goes idle after 7 days (it was 2 hours) and ends after 30 (it was 12 hours), so the operator signs in about once a month instead of several times a day. Sessions are still server-side, listed on Settings, Security, and revocable at any time.
- **Unlocking sensitive changes is off by default.** The padlock in the top bar, and the password and second factor it asks for before a sensitive change, now only exist with `KEELSON_STEP_UP=on`. Without it a signed-in session makes those changes directly; a stolen session cookie is then as powerful as the operator, which is why [Security](docs/reference/security.md) says to keep sessions to trusted devices and to turn it on if that is a risk. An install that wants the previous behaviour sets the variable once.

## [0.1.0] - 2026-11-12

First public version. Keelson is pre-1.0: expect rough edges (see [limitations](docs/limitations.md)).

### Agent
- One agent per server. It connects out to the dashboard (no inbound port), or you pair it with a one-time code, over SSH, or by file.
- Blue/green deployments with a health gate, drain, soak and automatic return to the previous version. Release steps, including a verified encrypted backup. Rollback and promotion of the exact image.
- Builds on the server, or on another server or a connected computer, with presets for Next.js, Node.js, Vite and static sites. No registry needed.
- GitHub integration: push and pull-request builds, signed webhooks, commit statuses, pull-request previews. A GitHub Action for CI-driven deploys.
- PostgreSQL: declared or managed databases, scheduled `pg_dump` backups with read-back checks, age encryption, local and S3 destinations, retention, guided restore, restore tests.
- Scheduled jobs (HTTP call, host program, one-off container) with overlap protection, history and failure alerts.
- Reverse proxy through Caddy or nginx, with drift detection.
- Notifications to Telegram, a webhook and a heartbeat URL. The last 200 are kept with their delivery status.
- Host load, memory and disk, and container CPU and memory, recorded every 30 seconds for 24 hours (`GET /v1/stats/host`, `GET /v1/stats/history`). App uptime and incidents kept for 30 days (`GET /v1/apps/{app}/availability`).
- Scoped, expiring API tokens, a REST API and an MCP server.
- **`keelson-agent config validate`** checks the apps file and its project files offline, as the agent loads them, with the file and line of each problem (`--format text|json|github`, `--strict` to fail on warnings; exit 0 valid, 1 invalid, 2 usage or an unreadable file). JSON Schemas of the apps file and of the project files, generated from the agent's own structs with each key's documentation as hover text, are in `docs/json-schema/` for completion in an editor ([Configuration](docs/reference/configuration.md)). CI fails when they are stale, when an example of the documentation does not pass `config validate --strict` and the schema, or when a wrong file passes either.
- **`keelson-agent doctor`** checks a server before or after an install, with a fix for each finding: the Docker engine, the configuration, the files it names (missing, unreadable, a secret readable by every account), the data directory and whether `agent.db` was written by a newer agent, the disks of the data directory and of Docker, Caddy's admin API, notifications and the way to the dashboard for a server that connects out. Exit 1 when something failed.
- **Prometheus metrics**: `GET /metrics` on the agent, in the text exposition format and behind the same token (and client certificate) as the other reads: the engine and the host, and for each app whether it is up, its restarts, its last deployment, and for each job and backup when it last ran and succeeded, plus the proofs the agent has seen (a restore tried, a key proven). A part that cannot be read leaves its series out and says so in `keelson_collector_success`. `docs/examples/prometheus` has a scrape configuration and alert rules with unit tests; CI lints a real agent's answer and tests the rules with `promtool` ([Metrics](docs/reference/metrics.md)).

### Dashboard
- First-run setup, projects and environments, forms and a YAML editor with validation, diff, versions and restore, an audit log, a readiness checklist, and a domains wizard with Cloudflare DNS.
- New projects from an image (no GitHub needed) or from a repository.
- Charts for resources over time, per-app availability, CPU and memory, a deployment summary, alert history in Activity, and memory and load in the server list.
- Two-factor authentication, passkeys, step-up unlock, sessions and an IP allowlist. Secrets are write-only.
- Settings, About shows the latest release and the command to update. The dashboard asks api.github.com for it once a day and sends nothing about your servers; set `KEELSON_UPDATE_CHECK=off` to turn it off.
- The Update page of a connected server shows whether the update worked.
- **A visual identity.** The Keelson mark (two frames of a hull over the keel) and its name in the sidebar, on the sign-in and setup pages, as the favicon and the app icon; a palette built on the mark's cyan and ink in both themes (the dark theme's primary action, focus ring and active tab are the brand cyan; every text pair still passes WCAG AA); Sora for the name and page titles, served from the repository. The logo files, colours and rules are in [`docs/brand`](docs/brand/README.md).
- **A layout of its own.** Home opens with the state of the fleet said once and large (an orb, the headline, apps up, deployments and backups) and the last 24 hours as 24 hourly bars, computed from the same data as the lists below; server tiles show disk, memory and load as gauges that stay neutral until a measure needs a look; the pipeline of a deployment is a connected rail; project cards have a state hairline and an environment rail; section titles, table headers and summary cards read as instrument labels in the display face; the active tab and sidebar item take the brand. The main area can now shrink, so a wide table scrolls inside its card instead of pushing the page sideways.

### Install
- One-command dashboard install (`deploy/install.sh`, compose, Caddy). Re-running it with `--version vX` updates an existing install: it keeps `.env`, the data volume and the master key, and copies the database to `<dir>/backups` first.
- Multi-architecture release images and agent binaries, built by the release workflow (with a dry-run mode).
- A failed agent upgrade is rolled back, including the agent database.

### Testing and CI
- CI runs the agent tests and the real-engine tests on amd64 and arm64 runners. New real-engine tests break a deployment on purpose: a release that exits at once never takes the site down, and an agent killed in the middle of the swap (old container renamed and no new one yet; new container started and not yet judged) comes back on the previous version and closes the deployment as rolled back. A frozen `agent.db` written by v0.1.0 must open, migrate and keep its history in every later version.
- `scripts/demo-rollback.sh`: a deployment that fails, on your machine with only Docker and Go: version 2 of a site cannot start, the agent puts version 1 back and the script checks that it serves again. It runs in CI on both architectures.

### Security
- The agent is built with Go 1.27.4, which fixes GO-2026-6859 (CVE-2026-97054) in `net/http`: an HTTP/1 server using `MaxBytesReader` could crash when its handler read the request body while writing the response header. The agent's enrolment route is one such handler. CI's `govulncheck` caught it; `agent/go.mod` now requires the fixed version.

### Documentation
- Hosting, architecture, a reference for the agent, examples, a migration guide, upgrade and restore procedures, and development notes.

[Unreleased]: https://github.com/0x2u/keelson/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/0x2u/keelson/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/0x2u/keelson/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/0x2u/keelson/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/0x2u/keelson/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/0x2u/keelson/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/0x2u/keelson/compare/v0.9.0...v1.0.0
[1.0.0-rc.13]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.12...v1.0.0-rc.13
[1.0.0-rc.12]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.11...v1.0.0-rc.12
[1.0.0-rc.11]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.10...v1.0.0-rc.11
[1.0.0-rc.10]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.9...v1.0.0-rc.10
[1.0.0-rc.9]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.8...v1.0.0-rc.9
[1.0.0-rc.8]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.7...v1.0.0-rc.8
[1.0.0-rc.7]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.6...v1.0.0-rc.7
[1.0.0-rc.6]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.5...v1.0.0-rc.6
[1.0.0-rc.5]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.4...v1.0.0-rc.5
[1.0.0-rc.4]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.3...v1.0.0-rc.4
[1.0.0-rc.3]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.2...v1.0.0-rc.3
[1.0.0-rc.2]: https://github.com/0x2u/keelson/compare/v1.0.0-rc.1...v1.0.0-rc.2
[1.0.0-rc.1]: https://github.com/0x2u/keelson/compare/v0.9.0...v1.0.0-rc.1
[0.9.0]: https://github.com/0x2u/keelson/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/0x2u/keelson/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/0x2u/keelson/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/0x2u/keelson/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/0x2u/keelson/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/0x2u/keelson/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/0x2u/keelson/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/0x2u/keelson/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/0x2u/keelson/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/0x2u/keelson/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/0x2u/keelson/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/0x2u/keelson/releases/tag/v0.1.0
