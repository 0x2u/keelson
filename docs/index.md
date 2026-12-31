---
# The site's home page: the words are here, the layout is .vitepress/theme/Home.vue.
layout: KeelsonHome
title: "Keelson: run your apps on your own servers"
titleTemplate: false
sidebar: false
footer: false

heading: Run your apps on your own servers
lead: Deploy, watch and fix every service from one console. A deploy that goes bad rolls back by itself.
actions:
  - {text: Get started, link: /getting-started}
  - {text: Everyday tasks, link: /everyday}
  - {text: View on GitHub, link: "https://github.com/0x2u/keelson"}

install:
  title: Install
  needs: On a Linux server with Docker, as root.
  command: curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
  then: Open the link it prints, choose a password, then press *Use this machine*.

imageAlt: "The console: every service by server, the controls and the log of the one that is down, the alarms."

rollback:
  title: A bad deploy undoes itself
  text: The new version starts next to the old one and gets traffic only once it is healthy. If it fails, nothing was switched. If it degrades just after, traffic goes back.
  service: storefront/web
  version: v2.15.0
  badge: Rolled back
  # state: live, down or none, the shapes of the dashboard.
  steps:
    - {state: live, title: Build, text: v2.15.0 is built on your server.}
    - {state: live, title: Start, text: It runs next to v2.14.1.}
    - {state: down, title: Health check, text: "/healthz answers 503, five times."}
    - {state: none, title: Traffic, text: Not reached. It never gets a visitor.}
  serving: v2.14.1 serves every request, from start to end.
  imageAlt: "A deployment that failed its health check: the step that failed, its log, and the version that still serves."

monitoring:
  title: What needs you stands out
  text: Services, sites visited from outside, live logs, failed requests, backups and server load are on one page. Normal is grey. Colour means a state, and every state has its own shape.
  imageAlt: "The Monitoring page: services, sites seen from outside, what needs a look, live logs and the latest deployments."

features:
  title: What it does
  rows:
    - {title: Deploys on push, text: "Connect GitHub: each push is built on your server and deployed. No registry needed.", link: /getting-started#6-deploy-on-every-push}
    - {title: Builds without a Dockerfile, text: "Node.js, Bun, Python, Go, PHP and static sites are recognised. For anything else, bring your Dockerfile or an image.", link: /reference/builds#what-is-recognised}
    - {title: Previews, text: "A pull request can get its own address, shown next to its checks.", link: /reference/previews}
    - {title: Canary releases, text: "Send a part of your visitors to the new version first, each step checked. A browser stays on one version.", link: /reference/deployments#canary}
    - {title: Backups you can test, text: "PostgreSQL, MySQL, SQLite and volumes, encrypted, on S3 if you want. One button tries a real restore of a database.", link: /reference/databases#backups}
    - {title: Alerts, text: "Telegram, Slack or mail when a deploy fails, a site goes down or a disk fills up.", link: /reference/notifications}
    - {title: Teams, text: "Accounts with roles, single sign-on, and an approval before production.", link: /accounts}
    - {title: One-click updates, text: "The dashboard and the agents update from a button, and go back by themselves if the new version fails.", link: /everyday#update-keelson}
    - {title: AI assistants, text: "An MCP server lets an assistant read your servers, and act only within the rights of its token.", link: /mcp}

file:
  title: One file per project
  text: A small agent on each server reads it and does the work, so your sites keep running even when the dashboard is off. The dashboard writes the file for you, and you can edit it by hand.
  link: /reference/configuration
  linkText: Everything the file can say
  code: |
    schema: 2
    project: shop
    source: {repo: example/shop, branch: main}

    services:
      web:
        kind: container
        build: {preset: nextjs}
        run: {port: 3000, health: {path: /api/health}}
        on: {push: {branches: [main]}}
      db:
        kind: database
        engine: postgres
        managed: true
        backups: {schedule: "0 3 * * *", keep: 30}

    routes:
      - {host: shop.example.com, to: web}

limits:
  title: Before you choose it
  text: Keelson is made for one person or a small team with a few servers.
  items:
    - "Docker only: no Kubernetes, and no Docker Compose files."
    - A service runs on one server. Nothing moves to another one by itself.
    - Tested for real on Debian 12 and 13.
    - "One maintainer: fixes go in the latest version only."
  link: /limitations
  linkText: Every known limit, and what has been tested

tasksTitle: What do you want to do?
tasks:
  - title: Deploy an app
    where: New project
    steps:
      - Press *New project*.
      - Choose a template, a repository, an image or a project file.
      - Read the file it shows, then press *Create*.
    note: It gets traffic only once it is healthy.
    link: /getting-started#4-deploy-an-app
    linkText: Deploy your first app
  - title: Deploy on every push
    where: Settings, Integrations
    steps:
      - Press *Connect GitHub* and choose your repositories.
      - Press *New project*, then *From a repository*.
      - Check the services Keelson found, then create the project.
    note: Each push to that branch is then built on your server. You need no registry.
    link: /getting-started#6-deploy-on-every-push
    linkText: Connect GitHub
  - title: Put it on a domain
    where: Proxy, Routes
    steps:
      - On the server's *Proxy* page, press *Enable the proxy*. Once per server.
      - In the project, open *Routes* and add your domain.
      - Create an *A* record from that domain to the server's address.
    note: The HTTPS certificate comes by itself.
    link: /getting-started#5-put-it-on-a-domain
    linkText: Domains and HTTPS
  - title: Find why a service is down
    where: Console
    steps:
      - On the console, click the service marked in red.
      - Read the reason and the log, on the right.
      - Press *Roll back* if it broke after a deployment. Otherwise, press *Restart*.
    link: /everyday#something-is-down
    linkText: When something is down
  - title: Go back to the previous version
    where: Console
    steps:
      - Click the service.
      - Press *Roll back*. It says which version comes back.
    note: After a failed deployment you have nothing to do. The old version never stopped serving.
    link: /everyday#a-deployment-failed
    linkText: When a deployment failed
  - title: Back up a database
    where: Server, Settings
    steps:
      - Make a key in your browser with one click. Keep the secret half on your computer.
      - In the server's *Settings*, give the public key and a place outside the server.
      - "Add a schedule to the database, in the project's file:"
    code: |
      db:
        kind: database
        engine: postgres
        managed: true
        backups: {schedule: "0 3 * * *"}
    link: /reference/databases#backups
    linkText: Databases and backups
  - title: Get alerts
    where: Settings, Notifications
    steps:
      - In *Settings, Connections*, add Telegram, Slack, mail or a webhook.
      - In *Settings, Notifications*, choose it for each server.
      - Press *Send a test*.
    link: /reference/notifications#set-it-up
    linkText: Set up notifications
  - title: Add another server
    where: Servers
    steps:
      - Open *Servers, Add server* and press *Make the command*.
      - "Run it on the new server. It looks like this:"
    code: |
      curl -fsSL https://keelson.example.com/install \
        | sudo sh -s -- --code <one-time code> --name server-b
    note: It opens no port. The agent calls the dashboard.
    link: /reference/servers#add-a-server
    linkText: Servers
  - title: Update Keelson
    where: Settings, About
    steps:
      - In *Settings, About*, press *Update to vX.Y.Z*.
      - Open *Servers* and press *Update N servers*.
    note: Your services keep running the whole time.
    link: /everyday#update-keelson
    linkText: Updates

pagesTitle: Every page
---
