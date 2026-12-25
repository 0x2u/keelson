# The dashboard

The dashboard is a web application (Next.js, React, TypeScript) to control and observe every server, alone or with [several people](./accounts.md). Agents deploy, health-gate, roll back, run jobs and send alerts on their own, so nothing breaks when the dashboard is off. This page describes what the dashboard shows and does, page by page. The words it uses (project, service, environment, deployment, connection, route) are defined in [Concepts](./concepts.md). Installing and securing it is in [Hosting](./hosting.md), and the interface rules are in [UI guidelines](./design.md).

## Layout

All the navigation is in the sidebar, and it follows where you are. At the top: the Keelson mark (back to the Console), when `KEELSON_STEP_UP=on` a padlock that unlocks sensitive changes, the notifications, and the search box, which opens the command palette.

On the pages of the fleet (Console, Environments, Activity, Delivery) it lists your projects and your servers, with a dot for the ones that are not fine; *Projects* and *Servers* open the page of all of them, and the `+` beside each adds one. Inside a project, a server or the settings it shows the pages of that one thing instead: *Console* goes back, and the name at the top switches to another project or server. At the bottom are the settings and the account menu (theme, appearance, shortcuts, the documentation, the dashboard's version with *Update available* when a newer release is known, sign out).

The line at the foot of every page says whether the pages follow the servers (*Live*, *Reconnecting…*, or *Stale since* a time), how many servers answer, the alarms, and what is under way with a link to it.

On a phone the sidebar becomes a bar at the top, with the pages of the project or the server you are in as tabs under it, and a bar at the bottom for the pages of the fleet.

- `Ctrl+K` or `⌘K` opens the command palette. It jumps to any page, project (and each of its tabs), service, environment, server, connection, host or deployment waiting for approval. It also opens the dialog of an action (deploy, roll back, promote, restart, stop) with the service already chosen, but never acts by itself.
- `g` then `h`, `p`, `e`, `s`, `a` or `c` goes to the Console, Projects, Environments, Servers, Activity or Connections. `?` lists the shortcuts.
- *Settings, Appearance* has the theme: the system's by default, light or dark. It is kept in your browser.

The pages refresh themselves when a server reports a change. A server that does not answer is said so where its data would be (*Not answering*, *Can't tell*), never shown as an empty list.

## Console

The first page is where the fleet is run from: pick a service, press what it should do, and see the effect in the same place. Nothing on it leaves the page.

- **The board** has every service, a line each, under its server (or its project, with *By project*): its environment, its state, the version it serves with the title of its commit, and when it changed. The line of a server has its load, memory and disk, each with a mark where normal ends. The lines never move when a state changes; what is not fine is marked at the edge of its line. *Needs a look*, *Under way* and *Stopped* show only those, and the filter takes any word of a name, a host, a server or a version.
- **The panel**, at the right, is the one that is picked: its state and why, **its controls** (deploy, roll back, promote, restart, stop or start; run now or back up now for a job or a database), each with what it will do or the reason it cannot (*Roll back* leads when the service is down and there is a version to go back to), the deployment that is under way with its steps, the end of its log and *Cancel*, *Approve* or *Reject*, why the last one failed when it did, the facts (what serves, who changed it, what a roll back returns to), and its log, live. A build made on another server is followed there: building, sending, starting, and the commit that waits behind it. Every control asks before it acts, as it does on the service's page. A server has its levels, its alarms and the way to its containers, images, databases, jobs, proxy and system.
- **Several at once.** Tick the services, or a whole server, and restart, start or stop them together: one after the other, with what each one answered.
- **Alarms**, under the board: what is not fine, most urgent first, with why: services, deployments, approvals, connections, the proxy, a certificate between the dashboard and a server that ends within 60 days, the machine's resources and what its own checks found (see *System* below). A push that GitHub told of and that deployed nothing is one too, for a week or until something newer is deployed. A line picks the service it is about. The bell at the end of a line puts it aside: until it changes (it happens again, or it ended and comes back), or for a day, a week or 30 days. It then counts nowhere, on the console, on the server or in the sidebar, and is in the *put aside* fold of the same list, with *Show again*. One that gets worse shows again at once. This only quiets the dashboard: the alerts of the agents go on ([Notifications](./reference/notifications.md) chooses those), and the page of the thing itself still says what is wrong.
- **Operations**, beside the alarms: what is under way, then the last changes of the services by the title of their commit, with who or what started each (a push, changed files, the name of a token, a person), and the runs of jobs and backups of the last day. A folder that publishes itself many times is one line with how many more. A line marks where your last visit ended.

It works from the keyboard: `j` and `k` (or the arrows) go through the lines, `/` filters, `x` ticks, `o` opens the page of what is picked, and `d`, `l`, `b`, `p`, `r` and `s` press deploy, deploy the latest commit, roll back, promote, restart, and stop or start. The address follows what is picked, so it can be sent to somebody.

*New project* is at the top. The figures of the day (requests, errors, response time, deployments) are on *Delivery*, and those of one service on its *Metrics* tab. A new installation gets a checklist of first steps instead; once it has a project, what is left of them (somebody told of failures, deployments on push, a second factor, a backup copy) is a line over the board, until it is done or hidden.

![The console: every service by server, the controls and the log of the one that is down, the alarms.](./images/home.webp)

## Projects

`/projects` lists every project: its state, its environments with their dots, its latest deployment and the servers that hold it. A line says when services need a redeploy or the project's file has issues.

**New project** (`/projects/new`) has three doors. All of them end at the project file, shown as text, checked by the agent as you type, and written only when you press *Create*.

- **From a repository.** Pick a repository the connected GitHub can reach, or a checkout on the server (a directory the agent builds from), and optionally a branch. Keelson reads the repository and proposes the services: it recognises a Dockerfile, a Next.js app (server or static export), a Vite app or a static site generator (Astro, Eleventy, Gatsby, Docusaurus, VitePress, Create React App, SvelteKit with the static adapter), a Node API, a Go or Python service, a Discord, Telegram or Slack bot, a browser extension, a static site and a compose file, with a sentence saying what made each guess. Without GitHub connected, public repositories can be read and private ones need a connection ([Hosting](./hosting.md#github)). The next step, *What it is*, lets you keep or drop each proposed service, give a host to the ones that answer HTTP, choose the connections they need (a bot needs its Discord or Telegram connection), pick the trigger (as suggested, every push, or a release tag) and the branch, and add a service by hand when the detection missed one. What the detection cannot tell, such as a port, is asked for rather than guessed.
- **From an image.** Run a public image, with its tag (`traefik/whoami:v1.10.3`), on a port, with an optional health path and an optional domain.
- **Import a project file.** Paste a project file you already have. It is checked as you paste it and created as it is.

Each door asks for the project's name and the server it goes to. A project goes to an online server that is not read-only here. The file step has *Take the proposal back* after you edit the text by hand, because editing ends the link with the form. It warns about a service that answers HTTP and has no host.

**A project page** (`/projects/[project]`) has a header (its state, the server and the repository it is built from) and its own pages in the sidebar. When several servers hold the project a picker chooses which one is shown, and `?server=` follows you from page to page. A count and a dot beside a page say how many things it holds and whether one needs a look.

| Page | Shows |
|---|---|
| Services | What needs doing first, then a line per service and environment: its state, its address, the version that serves and, for a container, the CPU and memory it takes, its *Logs*, and a menu to see its metrics, restart, stop or start it. A line opens on the pipeline of the service, from what starts a deployment to what serves; each stage opens its last run and can be edited. Then the jobs and the databases. |
| Environments | The declared environments with their state, what they serve and their hosts, and the previews. *New preview* creates one from a template with the versions you name, and each preview can be deleted. |
| Routes | The hosts of the project, their environment and kind, where they go and their restrictions; a lock marks a host behind a password. A route is added or edited here, and *Password protection* in its form asks visitors for a user name and a password ([Password protection](./reference/proxy.md#password-protection)). A password typed there is stored as a project secret and never shown again. |
| Resources | Databases (engine, state), volumes and declared secrets. |
| Connections | The connections the project's services use, whether the server holds them in full, and who uses them. |
| Configuration | [The review](#the-review-of-a-project), the project's file as text with a live check, its versions, and *Delete the project*. |
| Activity | The Activity feed filtered to this project. |

### The review of a project

On its *Configuration* tab, a project's setup is reviewed: what its file allows and production usually does not want, with what may happen and what to write instead. Nothing is refused or changed: the file is valid as it is.

| Finding | Severity |
|---|---|
| A database without backups, or whose backups are paused | warning |
| Backups that stay on the disk they protect | warning |
| A port published on every address of the server, past the proxy and ufw | warning |
| A container that reaches the host: the Docker socket, `docker.privileged`, the processes or the network of the host | warning |
| No notification channel, on the project or on the server | warning |
| A volume that no `database` service of engine `volume` or `sqlite` saves | info |
| No health check, no memory limit | info |

Services that are disabled and previews are left out. Data that is not saved counts in `production` only, or in every environment when none has that name. It reads the file, not what runs: whether a process runs as root inside its container is not looked at. The same list is `GET /api/v1/servers/{server}/projects/{project}/review` and the MCP tool `keelson_review_project`.

## Services

A service has one page per environment (`/projects/[project]/services/[service]?env=staging`), and a switch at the right of its tabs moves between its environments. The header shows its state and, when it is not fine, the cause.

**Overview.** *Container*: where it answers, since when, the CPU and memory it takes, its health and the version a roll back returns to, with its *Logs*, *Restart*, *Stop* and *Start*; for a job its schedule and last run, for a database its engine and backups. *Replicas*, for a service that runs [several containers](./reference/deployments.md#replicas): each with its state and its log. A container with a named volume that nothing backs up says so, with *Back it up*, which adds a [volume database](./reference/databases.md#volumes) to the project's file (with the key and destinations the server's other backups use, or asking for a key). *Last 24 hours*: requests, server errors and response time. *Deployments*: the latest three with their version, trigger, who started them and how long they took, each linking to its page; the older ones unfold.

**Metrics.** For a container, its CPU, memory and network as they are now, of all its replicas together or of one. For a service with a host, its traffic over an hour to 30 days: requests, errors, latency and the latest 5xx.

**Logs.** For a container: *Search every log* at the top, through the log of the container that serves and every past one at once, newest line first, by text, by level and by period. A level is what a line says of itself (`"level":"error"` in JSON, `level=warn`, `[error]`, `ERROR`…); a line that says none is only found by its text. Then its log as it is written, which you can filter, pause and download; with replicas, the lines of all of them, each with its number, or those of one. *Past logs* under it: what the containers that are gone wrote (replaced by a deployment, or removed because they failed), with the outcome of their deployment. One opens on its last lines, and *Search* looks through the whole log on the server; the address holds the search, so it can be shared. How long they stay is the *Logs* retention of the server.

**Configuration.** *Variables and secrets*: the names the project declares, where each has a value (this service, every service in the environment, the project or the server) and which wins. Values are write-only: you can *Set*, *Replace* or remove one, and a change that needs a redeploy says so. *Build variables* are arguments of the service's builds and end up in the image. *Connections used*. *Recipe*: what starts a deployment, what a deployment goes through and, for a service that publishes, where.

**Actions** are in the header. *Deploy* opens a dialog that takes a tag or a digest (container, database) or a version (the other kinds), or a commit to build, and offers the versions that ran before. For a commit it lists the latest ones on the project's branch (newest first, with its message, author and age) to pick from, and a service built from its repository opens on the latest, so one press of *Deploy* ships it; pasting a hash still works, and is the way when the repository cannot be read. A *tag* is the name of an image version in its registry (it can be moved to another image later); a *digest* is the exact fingerprint of one image and never changes. The menu has *Roll back* (to the version served before the current one), *Promote* (what serves here, as it is, to another environment of the service), and for a container *Start*, *Restart* and *Stop*. Each action says what it will change before it runs, and is disabled with its reason when it cannot be used. A server without a deploy secret is read-only here: every action is disabled with *Read-only server*. A service whose deployments wait for approval says so.

**A service that builds on another server.** When the project file says `build.on: <server>`, the service's facts say *Built on* that server, and deploying a **commit** of it (the *Deploy* dialog, a push through the GitHub webhook, the API or the MCP) does not start a deployment on the server that runs it. The dashboard first checks the builder (it is registered, has a deploy secret, answers, and can build) and refuses before doing anything when it cannot, saying that the serving server is untouched. Otherwise it starts the build there and answers at once: the toast says *Building <commit> on <builder>* and opens the builder's deployment page, because that is the only deployment that exists yet. The service page carries a notice while the handoff is going (*Building on <builder>*, *Sending the image*, *Starting the deployment*), with a link to the build's log and *Cancel build*, and a red one for 24 hours if it failed, with the cause and what still serves. When the build is over, the dashboard streams the image to the serving agent (checked by its SHA-256) and asks that agent to deploy it: from there it is an ordinary deployment of the serving server, with its steps, its gate, its soak and its rollback. A failure at any point before that leaves the serving server exactly as it was. One handoff runs per service at a time, it survives a dashboard restart, and one that has not finished in time (two hours of build) is given up. A tag, a digest, a version, a roll back and a promotion are not handed anywhere: they go to the serving server.

## Signing in

A link to a page (in an alert, on a commit) opens that page. If you are signed out you sign in first, whatever the way, and land on it.

## Deployments

A deployment page (`/deployments/[id]`) opens from a service's history, Home, Activity or a notification. The header has the service and environment, the status, the version and the server.

- **Summary.** One paragraph: a deployment that went well says what serves since when. One that failed, was cancelled or was rolled back says why, at which step, and which version still serves.
- **Steps.** A vertical timeline of what the deployment planned: fetch the source, before the build, build, before activation, activate, verify it is healthy, after activation, live. Each step has its status and duration, a failed step is open with what the engine said, and the ones never reached are muted. A deployment that went well collapses to one line.
- **Log.** Streamed while the deployment runs and grouped by step, with copy and download.
- **Facts.** Trigger, who, commit, version, previous version, the version serving after it, times and, when asked, the approval.
- **Approval.** A deployment held by a manual gate shows who asked to deploy what, what keeps serving until then, and *Approve* and *Reject* (each with an optional comment, kept in the audit log). Where the gate asks for several people it says who approved so far, and *Approve* is off, with the reason, for who already did or may not.

Actions follow the state. One button leads: *Approve* while a decision is owed, *Cancel* while it runs, *Roll back* or *Retry* once it is over. The menu holds the rest: *Retry* (deploys the same version again as a new deployment), *Roll back* and *Promote* (offered on the deployment that is the service's latest). See [Deployments](./reference/deployments.md) for what the agent does.

## Environments

`/environments` shows which version runs where: a row per service, a column per environment, and under a cell that is not what production runs, *differs from production* and a *Promote* that would align it. `?project=` narrows it to one project. Previews are listed under it with their address, status, commit and expiry ([Previews](./reference/previews.md)).

## Servers

`/servers` lists every server: its state, agent version (with *Update available* when the dashboard carries a newer one, or *Newer than this dashboard*), how many services it runs and when it last answered. A server that connects out says so, and a build machine is marked as one.

**Add server** (`/servers/new`) has one main card, *Connect with one command*: a one-time code and a `curl … | sudo sh` line to run on the server. The page waits and turns into a link when the server connects ([Agents that connect out](./reference/relay.md)). The dashboard must have an https address for this ([Hosting](./hosting.md#reaching-the-agents)). *Advanced* folds away the other ways, each a tab: *Install over SSH*, *Enrol with a code*, *A computer that connects* (a Mac or laptop that builds images and serves nothing), *Run it yourself*, *Existing agent* (an address and a token) and *Import a file* (several servers from a JSON file). See [Servers](./reference/servers.md).

**A server page** has these pages, in the sidebar:

| Tab | Shows |
|---|---|
| Overview | The verdict when the agent does not answer, the machine's resources, its services (each with its state and cause) and, only when something about it is wrong, the proxy. |
| Images | *Updates*: the images that run here whose tag was built again, or that a later version follows, and what each service does with that: take it by itself ([automatic image updates](./reference/deployments.md#automatic-image-updates), turned on there or in the service's settings) or not ([Image updates](./reference/servers.md#image-updates)). *Vulnerabilities*: what is known of them, what to update first ([Image scanning](./reference/security.md#image-scanning)), each with *Accept* to [accept it for a service](./reference/security.md#refusing-vulnerable-images), with why and until when. Each is off until you turn it on. |
| Proxy | The routes the proxy serves (hosts, where they go, version, state), whether its live configuration matches what the agent generates, and the services without a route ([Proxy](./reference/proxy.md)). A protected route has a lock, and one closed because a password has no value says why. |
| System | *Health*: what the agent sees of the machine itself, read only, by what it protects. *Exposure*: ports Docker publishes on every address (Docker's rules come before ufw's, so they are open whatever ufw says), databases and control ports (PostgreSQL, Redis, the Docker or Caddy admin API...) on a public address, UDP services that can amplify an attack, other open ports. *Containers*: those that hold the Docker socket, run privileged or share the machine's processes. *System*: security updates and a restart waiting ([what is looked at](#pending-updates-and-restarts)), root signing in with a password over SSH, the firewall weighed by what it protects. *Resources*: disk and memory. *Note* is worth knowing and not counted; what the agent may not read says *Cannot tell*, never *Fine*. What is not fine reaches *Needs attention* on Home. Then the build queue, the machine's resources over a range of hours, what the agent stores and for how long, the platform (agent, Docker and system facts, *Agent update available*) and, folded away, what Docker keeps on disk. *Docker disk usage*, folded away, has *Clean up* for build cache and unused images Keelson built ([Builds](./reference/builds.md#disk-and-cache)). |
| Observed | The containers Docker holds that no project's file declares. Keelson shows them and does not manage them. *Adopt* writes one into a project's file from its real state, as a service of the production environment, and from then on Keelson manages the running container as it is (status, logs, start, stop, restart) without recreating it; the service's first deployment replaces it, and the adopted version is not offered by *Roll back* afterwards ([Deployments](./reference/deployments.md#adopting-a-running-container)). |
| Settings | How the dashboard reaches the server (its address and certificates, or the connection the server keeps open), the *Agent* card with its update and uninstall, the public address, the domain new projects get by default, *Credentials* (when they were last rotated, when the certificates end, *Rotate credentials*; [Servers](./reference/servers.md#rotating-a-servers-credentials)), and *Remove this server*. |

![The System tab: health checks by what they protect, with what to do about each.](./images/system-health.webp)

### Pending updates and restarts

The agent looks at the system's packages a minute after it starts, then every six hours and within ten minutes of a change to the package database. It reads only, as its own unprivileged account, and refreshes nothing: the figures are those of the package lists the machine already has, and the check says how old they are. Lists over a week old, or none, make the answer *Cannot tell* instead of *Fine*.

| System | Updates | Restart needed |
|---|---|---|
| Debian, Ubuntu | `apt-get -s upgrade`, security ones told apart | `/run/reboot-required`, else a newer kernel in `/boot` |
| Fedora, RHEL and rebuilds | `dnf --cacheonly check-update`, security ones where the repositories say (not CentOS Stream) | `needs-restarting -r` (`dnf-utils`), else a newer kernel |
| Arch | `checkupdates` (`pacman-contrib`); security ones are not told apart | the running kernel is no longer installed |
| Alpine | `apk version -l '<'`; security ones are not told apart | a newer kernel in `/lib/modules` |

Security updates waiting are *Soon*, ordinary ones a *Note*. A restart is *Soon* when it is for the kernel or a core library. Each finding gives the command to run.

A server page also has the tabs *Containers* (`/servers/[id]/containers`, with a page per container), *Jobs* and *Databases* (`/servers/[id]/jobs`, `/servers/[id]/databases`, each with a *Run now*, *Back up now* or *Restore* where the kind has it) and *Configuration* (`/servers/[id]/config`, the server's own file as text with versions, see [Configuration](./reference/configuration.md)). A machine that only builds has Overview, System and Settings. *Update the agent* and *Uninstall the agent* are reached from Settings. *Update the agent* shows the version running and the one this dashboard carries. For a server that connects out it shows the command to run on the server, and for one added over SSH a wizard. A server whose agent is newer than the dashboard is not offered the update: update the dashboard first.

## Notifications

The bell in the top bar counts what is new and lists it for the last seven days: a failed or rolled-back deployment, a deployment waiting for approval, a service that is down, degraded or blocked, an agent that does not answer, a failed backup or restore test, a proxy out of sync. A condition that lasts is one item, and it stays in the list, quiet, once it ends. Each item links to the page that explains it, and *Mark all as read* clears the count. A successful deployment is not a notification. Where an agent sends alerts is set in [Settings](#settings), under Notifications.

## Activity

`/activity` is the record of everything, newest first: deployments, job runs, backups, alerts, changes made through the dashboard, the API or a CI workflow (who, from where), and security events. It filters by kind, server, project, service, person, failures only and period, and the filters are in the address. A server that does not answer is a row of its own, and one whose history cannot be read is named above the list. Home, projects and servers link here with their filter set.

## Delivery

`/delivery` shows the four delivery measures for the whole fleet over 24 hours, 7 days or 30 days, with a line per server ([Delivery performance](./reference/delivery.md)).

## Connections

*Connections* (`/settings/connections`) is the library of connections: bots, webhooks, backup buckets, registries and accounts, each named `<type>/<name>`, added once and assigned to the servers that use them. The secret half of a connection is stored encrypted and sent to a server only when you assign it. A Telegram bot is added from its token alone: the dashboard finds the chat and sends it a test message ([Telegram](./reference/notifications.md#telegram)). Each row can be tested, assigned to servers, edited and deleted. See [Connections](./reference/connections.md). GitHub and Cloudflare are connections of the dashboard's own scope: no agent ever receives them.

## Settings

`/settings` is the dashboard's own: who can sign in, what can call its API, the outside services it talks to. Its overview says where each section stands in one line and ends with *About* (the dashboard's version, the agent it installs, and the update, see [Hosting](./hosting.md#upgrading)). The sections:

- **Appearance**: the theme of this browser.
- **Security**: an authenticator app, passkeys, recovery codes, and the signed-in sessions, each of which can be revoked. *Revoke all access*, after a suspected leak, ends the other sessions and every API token and then rotates the servers' credentials ([Security](./reference/security.md#suspected-leak)).
- **Accounts**: who else may sign in, with which role and for which projects, and single sign-on ([Accounts](./accounts.md)).
- **API tokens**: scoped, expiring tokens for scripts, CI and the [MCP server](./mcp.md) ([Hosting](./hosting.md#api-tokens-rest-api-and-mcp)).
- **Connections**: the library above.
- **Notifications**: one place for where each server reports deployments, services going down and failing jobs. The channels are connections from the library, and a server's file names the ones it uses ([Notifications](./reference/notifications.md)).
- **Status pages**: public pages that say whether services are up ([below](#status-pages)).
- **Retention**: for each server, how many deployments and how long logs, artifacts and stats are kept, and the form that changes it in the server's file.
- **Capabilities**: what the model can express and what the agent runs today, from the agents themselves. The dashboard builds its menus and forms from this list.
- **Backup**: downloads a consistent copy of the dashboard's own database, and says when the last one was taken ([Hosting](./hosting.md#what-to-back-up)).
- **Integrations** (`/settings/integrations`): connecting the GitHub App and Cloudflare, described in [Hosting](./hosting.md#github).

## Status pages

A status page is a public address of this dashboard (`/status/<name>`) that says whether the services you choose are up, how they did over the last 30 days, day by day, and their incidents. *Settings → Status pages* makes one: a title, the services with the name visitors see, in any project and on any server, and an optional message for a planned maintenance or an incident. It is off until you publish one, and deleting it closes its address.

- **What visitors see**: the title, the message, those names, up or down, percentages, and the times of the incidents. Never a server, a project, a version or the reason of a failure. They do see the address of this dashboard: put it on a page only if that is fine with you.
- **Where the figures come from**: the same record as *Availability* on a service. A service counts as down after three failed checks in a row, 15 seconds apart, and only services that run in containers are watched. One you stopped is shown as down. The check is made on the server itself, so a DNS or network problem between a visitor and the server does not show.
- **When a server does not answer**, its services are *Not known*, with the past they had: the page never says that all is well without having asked.
- Servers are asked at most once a minute for a page, however many visitors it has. `KEELSON_ALLOWED_IPS` applies to status pages like to everything else.

## Versions

Releases are tags `vX.Y.Z`, and the agent and the dashboard in an image carry the same one (`v0.1.0`, or `v0.1.0-3-gabc1234` between tags, `-dirty` for a local change, `dev-<hash>` with no tag). The dashboard compares versions as semver. An agent older than its dashboard is offered the update. An agent newer than its dashboard is not, and the dashboard says to update itself first. *Settings → About* shows the dashboard's own version.

The dashboard's security model is in [Security](./reference/security.md).
