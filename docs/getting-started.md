# Getting started

From nothing to a site on HTTPS in about ten minutes.

## Before you start

You need a Linux machine with:

- **Docker Engine** and its compose plugin, 2.24 or newer;
- **systemd** and root access;
- ports **80 and 443** open, for a public site.

A small VPS is enough. Debian 12 and 13 are tested.

## 1. Install the dashboard

Run this on the machine:

```bash
curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
```

It prints a link. That's the address of your dashboard, with a one-time setup token.

Choose how you reach it by adding an option at the end of the command:

| You want | Add | The address |
|---|---|---|
| The simplest | nothing | `https://203-0-113-5.sslip.io`, made from your public IP. No DNS to set up. |
| Your own domain | `-s -- --domain keelson.example.com` | `https://keelson.example.com`. Its DNS record must already point here. |
| Nothing public | `-s -- --private` | `http://127.0.0.1:3000`, on this machine only. |

With `--private`, open a tunnel from your computer, then the link:

```bash
ssh -L 3000:127.0.0.1:3000 you@server
```

**Which one?** Push to deploy and a second server need an address they can call: one of the first two. You can move to a domain later in *Settings, Address*.

**Lost the link?** The token is in the log: `cd /opt/keelson && docker compose logs dashboard | grep "setup token"`.

## 2. Sign in

1. Choose a password of 12 characters or more.
2. Download the **recovery file** and keep it away from this machine. Without it, a backup of the dashboard cannot be read.
3. Add a second factor, or skip it for now.

The first page then lists what is left to do.

![The first page after setup: Use this machine, then a list of steps.](./images/first-run.webp)

## 3. Add a server

**This machine:** press **Use this machine**. It takes a few seconds.

**Another machine:** open *Servers, Add server*, press *Make the command*, and run the command it shows on that machine. It looks like this:

```bash
curl -fsSL https://keelson.example.com/install | sudo sh -s -- --code <one-time code> --name server-a
```

The other machine needs no open port: its agent calls the dashboard, not the reverse. For SSH and other ways, see [Servers](./reference/servers.md).

![The Servers page: each server with its state, load, memory and disk.](./images/servers.webp)

## 4. Deploy an app

Press **New project** and choose where it comes from:

- **A template:** a ready app such as Uptime Kuma or Vaultwarden. [List](./templates.md).
- **A repository:** your code, built on your server.
- **An image:** anything from a registry.
- **A project file:** one you already have.

To try it, choose *From an image*:

1. Image `traefik/whoami:v1.10.3`, port `80`.
2. Name it `whoami` and choose the server.
3. Read the file it shows, then press *Create*.

The deployment page shows each step. Without a domain, the service answers on a port of the server, such as `127.0.0.1:8100`. The service page says which one.

## 5. Put it on a domain

1. Open the server's **Proxy** page and press **Enable the proxy**. You do this once per server.
2. In the project, open **Routes** and add your host, for example `whoami.example.com`.
3. At your DNS provider, create an `A` record from that host to the server's public address.

The certificate comes by itself once the record is live.

**No domain yet?** The host field offers a free `….sslip.io` name when the dashboard uses one. One click, no DNS.

If another program holds port 80 or 443, the Proxy page says which one and how to free it.

## 6. Deploy on every push

1. In *Settings, Integrations*, press **Connect GitHub**. Approve it on GitHub and choose your repositories.
2. Press **New project**, then *From a repository*. Pick the repository, the branch and the server.
3. Check the services Keelson found, then create the project.

Its first version is built and deployed at once. From now on, each push to that branch does the same. Pull requests can get their own [preview](./reference/previews.md).

A **public** repository works without connecting GitHub: type `owner/repo`. After the first version, you deploy it by hand.

**It writes files?** What Keelson found is under *Files to keep*: a SQLite database, uploads. Add what is missing, since a deployment erases the rest ([how](./reference/builds.md#files-to-keep)).

**A script?** Choose when it runs: all the time, at set times or when you start it ([how](./reference/jobs.md#a-script-of-your-repository)).

## 7. Roll back

Open the service and press **Roll back**. It returns to the version that served before.

You rarely need it after a failed deploy: a new version must pass its health check before it gets traffic. If it fails, the old one never stopped serving.

## What to do next

- **Get alerts** when something breaks: [Notifications](./reference/notifications.md).
- **Back up your data**: [Databases and backups](./reference/databases.md).
- **Back up the dashboard** in *Settings, Backup*: [what to back up](./hosting.md#what-to-back-up).
- **Learn the daily actions**: [Everyday tasks](./everyday.md).
