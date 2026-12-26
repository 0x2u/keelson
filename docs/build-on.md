# Building on another server

Build on one machine, run on another. The server that hosts your site keeps its memory for your visitors.

Use it when:

- the build needs more memory than the server has;
- the build reads a database that only another machine can reach.

## Set it up

1. **Name the builder** in the project's file, on the service:

   ```yaml
   services:
     web:
       kind: container
       build: {preset: nextjs, on: forge}     # forge is the name of the server that builds
   ```

2. **Put the same project file on the builder.** It builds the service but does not run it.
3. **Set the build variables on the builder**, if the build needs any. They stay there: the server that runs the site never sees them.
4. **Check the builder's limits** (`platform.build_limits` in its file). A build above them is refused, with the limit named.

The dashboard needs a deploy secret for both servers, which it has by default.

## What happens on a push

1. The builder builds the commit.
2. The dashboard sends the image to the server that runs the service, and checks it arrived whole.
3. That server deploys it like any other version: health check, switch, rollback if it fails.

If something fails before step 3, your site has not changed. The console shows where it is: *Building*, *Sending*, *Starting*.

One build runs per service at a time. A newer commit waits behind it. A build is given up after two hours.

## Good to know

- **Only commits are built there.** A tag, a rollback or a promotion goes straight to the server that runs the service.
- **Your server never builds by mistake.** It refuses a commit when `build.on` names another machine.
- **Previews are not supported** for such a service.
- The builder keeps the last images it built (`keep_images`) and deletes older ones.

## Reach a database during the build

Some sites read their database to build their pages. Prefer an SSH tunnel from the builder over opening the database to the internet:

- a dedicated account on the database's server, with no shell, that can only forward to that one port;
- a read-only database user, limited to the tables the build needs, with a connection limit and a timeout.

Bind the tunnel to Docker's bridge address rather than using `network: host`. The build then reaches the database, and nothing else on the machine.

## Why it works this way

- **No registry.** The image goes through the dashboard, checked by its SHA-256. There is no other service to run or password to keep.
- **No remote access to Docker.** The server that runs your site gets no right on the builder.
- **It survives a restart.** The dashboard saves where it is, and continues.

The routes used are in [API](./reference/api.md), the limits in [Builds](./reference/builds.md#build-machines).
