# Design: building on another machine (`build.on`)

Status: implemented in the agent and the dashboard; not rolled out to every server yet (see [Limitations](./limitations.md)).

## The problem

Some builds cannot run where the service runs. The first real case: a Next.js site whose build prerenders pages from its production database (16,000 products). The server that serves it has 4 GiB of RAM and the database on its loopback; the machine that should build has the memory and a tunnel to the database. Today the build runs on the serving machine, takes its memory, and cannot reach what only the builder reaches.

## What was checked

### Where the build runs

| Option | Verdict |
|---|---|
| On the serving server (today) | Takes the memory of the machine that serves visitors, and sees none of what the builder reaches. Fine for a small site on a big machine; wrong here. |
| In an outside CI, an image registry in between | Contradicts the purpose of Keelson (one tool from commit to production) and adds a credential, a registry and a second place where the pipeline lives. A registry stays useful later for many servers; it is not needed for two. |
| Build once in staging, promote the artifact to production | The professional pipeline when the image does not depend on its environment. It does not hold for this site: Next.js bakes `NEXT_PUBLIC_*` values into the bundle, and they differ between staging and production, so each environment needs its own build. Promotion also stays inside one server today. |
| A remote Docker engine on the builder, driven from the serving agent | Gives the serving server a credential on the builder's engine, which is root there. More access than needed. |
| **A build job on the builder, then the image moves to the serving server** | Chosen. The builder gets a build, not a deployment; the serving server receives an image it verified by SHA-256. The agent already had the routes that move an image (`POST /v2/artifacts/export`, `PUT /v2/artifacts/import`). |

### How a build reaches a database that is not on the builder

| Option | Verdict |
|---|---|
| Build without the database (render pages on demand, with a cache) | Right when the pages can change at request time, and with a cache it costs nothing in speed or SEO. It is a change to the application, so it stays the application's choice, not a requirement of the platform. A build that reads data is normal for catalogues and documentation: the HTML is complete and cached. |
| Expose PostgreSQL to the builder's address | A database port open on the internet, defended by one firewall rule and a password. More surface than the others. |
| A replica or a restored copy on the builder | The data is stale by the time the build runs, and a restored copy carries the customers' personal data to a machine that builds other people's code. A filtered copy removes that but adds a pipeline to maintain. |
| A private network between the two (WireGuard, Tailscale) | Equivalent in security to the tunnel, with more to install and keep. Worth it when many things share it. |
| **An SSH forward, from a dedicated account that can only forward** | Chosen. Already in place and checked: a dedicated account with no shell, `AllowTcpForwarding local`, `PermitOpen 127.0.0.1:5432`, key only, PostgreSQL on loopback and port 5432 closed in the firewall. |

The tunnel is the right mechanism for this topology. What can be better is around it:

1. **Least privilege on the role.** The read-only role `md_build` can read `orders` and `orderItems`, which hold customers' data, and has no connection limit. Give it only the tables the build reads, through views that expose only the needed columns; add `CONNECTION LIMIT`, `default_transaction_read_only = on` and a `statement_timeout`.
2. **Do not give the build the builder's whole network.** `network: host` lets the Dockerfile's code see every port the builder listens on. Bind the forward on the Docker bridge address instead and let the build run on the bridge: it reaches the database and nothing else on loopback.
3. **Watch the tunnel.** A systemd unit outside Keelson is a part nobody monitors: a failed tunnel shows up as a failed build. The builder's agent should report whether the route to the database answers.
4. **Secrets belong to the builder.** The build variables (`DATABASE_URL`, a Sentry token) live in the builder's secret store, in the scope `build:project/service@env`, never in the project file and never on the serving server.

## The design

The builder holds **the same project file** as the server that runs the service, and `build.on` in it names the builder. Nothing new is invented for the build: it is a deployment, with its record, its steps, its log and its page, on a service the builder knows but does not run.

**On the builder.** A service whose `build.on` names this server, and which runs elsewhere, is a *build-only instance* (`build_only: true` in `GET /v2/services/{ref}`). It is not listed among the services of the server, has no container, no route, no state to observe. It accepts one deployment: a commit (`sha`, with `source` or the project's `source.dir`). That deployment runs the steps `source` and `build` and ends `succeeded`, the steps from `before_activate` to `live` marked `skipped`. Start, stop, restart, rollback, promote and a deployment of a version are refused (`409`, `service is only built on this server`). Before anything is downloaded, the build is checked against `platform.build_limits` of the builder (memory, CPUs, timeout, source size, source hosts, `host_network`): a build above a ceiling is refused with the ceiling named, never reduced. The runtime inputs of the service (environment file, connections, secrets it receives when it runs) are not read, so the builder does not need them. The build variables are read from the builder's own write-only store, scope `build:project/service@env`: a database URL reachable only from the builder stays on the builder. The builder keeps the newest `keep_images` images it built and removes the older ones.

**On the server that runs the service.** It refuses to build a commit of a service whose `build.on` names another server (`409`, the builder is named): the build cannot silently run on the machine that serves visitors. The service view says `build_on: <server>`.

**The dashboard** carries the build between the two, as a persisted *handoff* so that a restart of the dashboard does not lose it:

1. start the build-only deployment on the builder (`POST /v2/services/{ref}/deployments` with the commit and the archive of the commit with its short-lived token);
2. follow it to its end; a failure here leaves the serving server exactly as it was;
3. stream the image from the builder (`POST /v2/artifacts/export`, with its SHA-256 in `X-Keelson-Sha256`) to the serving agent (`PUT /v2/artifacts/import`), which checks it against the SHA-256, records it as built here, and writes nothing when it has the version already;
4. ask the serving agent to deploy that version. It is on the engine already, so nothing is pulled; the switch, the soak, the checks, the migration step and the rollback are those of any deployment.

## What does not change

Everything after the image exists: the release steps, the backup before the migration, the alternation of ports, the verification and the rollback. The serving server never builds, so a build cannot take its memory.

## Tests

- Agent (fake engine): a builder builds a commit and stops there (steps, no container, no proxy change, recorded as built here), refuses what is not a commit, refuses each ceiling before downloading, keeps the newest images, does not read the runtime inputs; the serving side refuses to build; views and artifact routes of build-only services.
- Dashboard: the handoff against fake agents (success; builder down; build fails; transfer interrupted; checksum mismatch; serving server refuses the import), asserting each time what the serving server still serves.
- End to end, real Docker engine: `scripts/e2e-build-on.sh` starts two agents, builds on one, removes the image from the engine, moves the archive to the other, deploys it, and checks the container answers.

## Rollout

New agent on the builder first (it only gains behaviour for services that name it), then on the serving server, then the dashboard. Before the dashboard that carries the handoff is deployed, a serving agent that has the new version refuses commit deployments of a service that names a builder, so nothing is built by accident on the machine that serves. To use it: put the project file on the builder, put the build variables in the builder's store (`build:project/service@env`), and make sure the builder's `platform.build_limits` allow what the build asks for.
