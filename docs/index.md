---
# The site's home page: the words are here, the layout is .vitepress/theme/Home.vue.
layout: KeelsonHome
title: Keelson
titleTemplate: Documentation
sidebar: false
footer: false

heading: Run your apps on your own servers
lead: Deploy, watch and fix every service from one console. A deploy that goes bad rolls back by itself.
actions:
  - {text: Get started, link: /getting-started}
  - {text: Everyday tasks, link: /everyday}

install:
  title: Install
  needs: On a Linux server with Docker, as root.
  command: curl -fsSL https://github.com/0x2u/keelson/releases/latest/download/install.sh | sudo sh
  then: Open the link it prints, choose a password, then press *Use this machine*.

imageAlt: "The console: every service by server, the controls and the log of the one that is down, the alarms."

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
