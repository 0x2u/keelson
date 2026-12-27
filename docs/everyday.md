# Everyday tasks

What to press for the things you do most. Everything starts on the **Console**, the first page.

![The console: every service by server, the controls and the log of the one that is down, the alarms.](./images/home.webp)

Click a service on the left. Its state, its buttons and its log are on the right.

## Something is down

1. Open the console. The service is marked in red, and **Alarms** says why.
2. Click it and read the reason and the log.
3. Did it break after a deployment? Press **Roll back**.
4. Otherwise press **Restart**. If it goes down again, the log has the cause.

## A deployment failed

The version before it still serves, so nothing is urgent.

1. Click the service, then **Steps and log**. The page opens on the step that failed.
2. Fix the cause and push again, or press **Retry** if the cause was outside, such as a registry that did not answer.

![A deployment that failed its health check: the step that failed, its log, and the version that still serves.](./images/deployment-rolled-back.webp)

## Deploy a version

Press **Deploy** on the service. What it offers depends on where the service comes from:

- **Built from a repository:** the latest commits, newest first. Press *Deploy* for the newest one, or pick another.
- **An image:** type a tag, such as `v1.4.0`.

## A push deployed nothing

It shows in **Alarms** with the reason. The usual causes:

- The push went to another branch than the one in the project's file.
- No file under the service's `paths` changed.
- GitHub calls an old address of the dashboard. *Settings, Integrations* says so, and **Send them here** fixes it.

## Copy staging to production

Press **Promote** on the staging service. Production gets exactly what staging runs, with no new build. *Environments* shows which version runs where.

## Find a line in the logs

Open the service, then **Logs**. The search looks through the current log and those of past containers. Filter by text, level and time.

## Change a secret

1. Open the service, then **Configuration**, then *Variables and secrets*.
2. Press *Set* or *Replace* and type the value. It is never shown again.
3. Redeploy the service: it keeps the old value until then.

## Restore a database

1. On the console, click the database and press **Restore**.
2. Choose a backup, and paste your backup key if it is encrypted.
3. For PostgreSQL, restore it into a **new** database to look at it first, or over the current one. Keelson makes a backup before it overwrites anything.

Details and limits: [Databases and backups](./reference/databases.md).

## Update Keelson

1. *Settings, About* shows **Update to vX.Y.Z** when a release is out. Press it. The dashboard is away for about a minute, and goes back by itself if the update fails.
2. Then open *Servers* and press **Update N servers**.

Your services keep running the whole time. No button? See [Upgrading](./hosting.md#upgrading).

## Update a server's system

Keelson tells you when updates or a restart are waiting, on the server's **System** page, with the command to run. It does not install them yet.

A restart stops the sites of that server for a minute or two. They start again by themselves.

## Get fewer alerts

- **In the dashboard:** press the bell at the end of an alarm to hide it for a day, a week, 30 days, or until it changes.
- **In Telegram, Slack or mail:** choose the events in *Settings, Notifications*.

## Work from the keyboard

`⌘K` or `Ctrl+K` finds any page or action. `?` lists every shortcut.

On the console: `j` and `k` move, `/` filters, `d` deploys, `b` rolls back, `r` restarts. Each action asks before it starts.
