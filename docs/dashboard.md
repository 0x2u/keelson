# The dashboard

What each page is for. For the steps of a task, see [Everyday tasks](./everyday.md). For the words, see [Concepts](./concepts.md).

## Find your way

- **The sidebar** follows you. On the main pages it lists your projects and servers. Inside a project or a server it lists the pages of that one, and *Console* goes back.
- **A coloured mark** beside a name means it needs a look.
- **The line at the bottom** says whether the page is live, how many servers answer, the alarms and what is under way.
- **`⌘K` or `Ctrl+K`** goes to any page, or opens an action such as *Deploy* with the service already chosen.
- **Right-click anything, on any page.** A service, a job, a database, a deployment, a server or a project opens its menu: its actions, its settings, its pages, and its name or address to copy. Any other line gives its buttons, and the rest of the page gives the menu of what the page is about. On a phone, hold a finger on the line. A field, a selected text and a link to another site keep the menu of the browser; with Shift, you get it anywhere.
- **`?`** lists the keyboard shortcuts.

Pages update by themselves. A server that does not answer is shown as *Not answering*, never as an empty list.

The theme follows your system. *Settings, Appearance* fixes it to dark or light.

## Console

The first page. Pick a service, act on it and watch the result, without changing page.

![The console: every service by server, the controls and the log of the one that is down, the alarms.](./images/home.webp)

| Part | What it is for |
|---|---|
| **The list** | Every service with its state and version, by server or by project. Lines never move when a state changes. |
| **The panel**, on the right | The service you picked: why it is in that state, its buttons, the deployment under way and its log. For a database: back up, test a restore, restore, and its last backups. Under the name, the pages of the service; the name opens the first. |
| **Alarms** | What is not fine, most urgent first. |
| **Operations** | What is under way, and the last deployments, jobs and backups. |

- **Right-click** a line, an alarm or the empty part of the list for its menu. Here it also ticks services. **…** in the panel opens the same one.
- **Several at once:** tick services, or a whole server, then restart, stop or start them together, from the panel or from a right click on one of them.
- **Hide an alarm:** press its bell. It comes back when it changes, or after the time you choose. This does not stop the [alerts sent by your servers](./reference/notifications.md).
- **Share what you see:** the address of the page includes the service you picked.
- **Keyboard:** `j` `k` move, `/` filters, `x` ticks, `o` opens, `m` opens the menu. `d` deploys, `l` deploys the latest commit, `b` rolls back, `p` promotes, `r` restarts, `s` stops or starts.

## Projects

*Projects* lists them all. **New project** creates one from a template, a repository, an image or a project file. Whatever you choose, you see the file before anything is created.

![A project: its services with their state, address and version, then its jobs and databases.](./images/project.webp)

From a repository, Keelson looks at the code and proposes the services. It knows Dockerfiles, Next.js, Nuxt, SvelteKit, React Router, Remix, Astro, Angular and other Node.js apps, FastAPI, Flask, Django and other Python apps, Laravel, Symfony and other PHP sites, Go, static sites, monorepos, chat bots and browser extensions. You can change everything it proposes.

A project has these pages:

| Page | What you do there |
|---|---|
| **Services** | See each service, its address, version and use of the machine. Open one, or change how it is built and deployed. |
| **Environments** | See production, staging and the previews. Create or delete a preview. |
| **Activity** | See what happened in this project. |
| **Routes** | Add a domain, a redirect, or a [password](./reference/proxy.md#password-protection) in front of a site. |
| **Resources** | See its databases, volumes and secrets. |
| **Connections** | See which bots, buckets and accounts it uses. |
| **Configuration** | Edit its file, go back to an older version, read the review, delete the project. |

### The review of a project

The *Configuration* page lists what is risky or missing in the file, and what to write instead. It never blocks you.

| What it finds | Level |
|---|---|
| A database with no backup, or with paused backups | warning |
| Backups kept only on the disk they protect | warning |
| A port open to everyone, past the proxy and the firewall | warning |
| A container with access to the host (Docker socket, privileged, host network or processes) | warning |
| No alert channel | warning |
| A project on the network it shares with the others: one button moves it to its own | warning |
| A volume that nothing backs up | info |
| A migration that is not tried on a copy first: one button turns it on | info |
| No health check, or no memory limit | info |

It reads the file, not the running containers. Previews and disabled services are left out. Data without a backup counts in `production` only.

## Services

The page of one service in one environment. Switch environment at the right of the tabs.

| Tab | What it shows |
|---|---|
| **Overview** | Where it answers, its health, the last 24 hours and the last deployments. |
| **Metrics** | CPU, memory, network, and its traffic if it has a domain. |
| **Logs** | The live log, a search through every log, and the logs of past containers. For a service with a domain, choose *Output* (what it writes), *Visits* (who asks for which page) or *Both*. |
| **Configuration** | Its secrets and variables, its connections, and what starts a deployment. |

The buttons at the top:

| Button | What it does |
|---|---|
| **Deploy** | Puts a commit, a tag or a version in service. |
| **Roll back** | Returns to the version served before. |
| **Promote** | Sends what serves here to another environment, with no new build. |
| **Restart**, **Stop**, **Start** | For containers. |

Each one says what will change before it starts. A button you cannot use says why. *Read-only server* means that the dashboard has no deploy secret for that server.

If a volume has no backup, the page says so and **Back it up** adds one.

A service can be built on one server and run on another. The page then follows the build, the transfer and the start. See [Building on another server](./build-on.md).

## Deployments

One page per deployment: its steps, its log, who started it and which version serves now. A step that failed is already open.

- While it waits for approval: **Approve** or **Reject**.
- While it runs: **Cancel**.
- Once it is over: **Retry** or **Roll back**.

[Deployments](./reference/deployments.md) explains each step.

## Environments

Which version runs where: one line per service, one column per environment. When they differ, **Promote** aligns them. Previews are listed below.

## Servers

*Servers* lists your machines. **Add server** shows one command to run on a new one. [Other ways](./reference/servers.md#other-ways-to-add-a-server) are under *Advanced*.

A server has these pages:

| Page | What you do there |
|---|---|
| **Overview** | See its state, its load and its services. |
| **Services** | See each service that stays up, its log and its use of the machine. |
| **Jobs**, **Databases** | Run a job, back up or restore now. |
| **Images** | See [image updates](./reference/servers.md#image-updates) and [known vulnerabilities](./reference/security.md#image-scanning). |
| **Traffic** | See requests, errors and response times. |
| **Proxy** | Turn the proxy on and check the domains. |
| **System** | See the health of the machine. |
| **Observed** | See containers Keelson does not manage, and **Adopt** them. |
| **Configuration** | Edit the server's file and go back to an older version. |
| **Settings** | Update the agent, rotate credentials, remove the server. |

A machine that only builds has *Overview*, *System* and *Settings*.

### Health of the machine

The *System* page checks what matters and says what to do about it.

![The System page: health checks, each with what to do, and the use of the machine.](./images/system-health.webp)

| Group | What is checked |
|---|---|
| **Exposure** | Ports open to the internet, including those Docker opens past the firewall. Databases and control ports on a public address. |
| **Containers** | Those with the Docker socket, privileged mode or the host's processes. |
| **System** | Updates and restarts waiting, SSH sign-in, the firewall. |
| **Resources** | Disk and memory. |

The agent only reads: it changes nothing on the machine. *Cannot tell* means that it had no way to know, not that all is fine.

**Clean up**, under *Docker disk usage*, frees the space of old builds and images.

### Pending updates and restarts

When a restart is waiting, [plan it for the night](./reference/servers.md#restarting-a-server) from the same page.

The agent looks every six hours, and soon after a change of the packages. It does not download new package lists: it says how old they are, and *Cannot tell* after a week.

| System | Updates | Restart needed |
|---|---|---|
| Debian, Ubuntu | `apt-get -s upgrade`, security ones told apart | `/run/reboot-required`, or a newer kernel in `/boot` |
| Fedora, RHEL and rebuilds | `dnf --cacheonly check-update`, security ones when the repositories say so | `needs-restarting -r`, or a newer kernel |
| Arch | `checkupdates` (package `pacman-contrib`) | the running kernel is no longer installed |
| Alpine | `apk version -l '<'` | a newer kernel in `/lib/modules` |

## Monitoring

What is happening now, on one page that fills itself:

![The Monitoring page: services, sites seen from outside, what needs a look, live logs and the latest deployments.](./images/monitoring.webp)

- **Services**: which ones are live, with their CPU and memory.
- **Sites, seen from outside**: up or not, and how fast they answer.
- **Needs a look**: the open alarms.
- **Live logs**: the lines of all your services as they are written, each with the name of its service. Filter by word or by service, or pause. Choose *Output*, *Visits* or *Both*. It follows 16 services per server at most, the running ones.
- **Deployments**, **Failed requests** and **Jobs and backups**.
- **Charts** of each server: load, memory, disk, requests, errors and response time, over a day, a week or a month.

A server keeps its load, memory, disk and CPU for one day unless its file says more: set [`platform.retention.stats`](./reference/configuration.md) to `30d` to fill the longer charts. Traffic is kept for a month.

A wide screen shows four or five panels side by side.

**Customize** arranges the page: drag a panel to move it, change its width, remove it, or **Add panels** for everything, one server or one service (its log, CPU, memory, traffic). A page holds 4 live logs at most. Each account has its own page, with the projects it may see. *Start over* brings back the first one.

## Activity

Everything that happened, newest first: deployments, jobs, backups, alerts, changes and sign-ins, with who did each. Filter it by server, project, person or period. The filters are in the address, so you can share them.

## Delivery

How often you deploy, how many deployments fail, and how fast you recover, for all your servers. [How it is measured](./reference/delivery.md).

## Notifications

The bell lists the problems of the last seven days, each with a link to its page. It is for people looking at the dashboard. To be told elsewhere, [set up alerts](./reference/notifications.md).

## Settings

| Page | What you do there |
|---|---|
| **Security** | Second factor, passkeys, recovery codes, open sessions. *Revoke all access* after a [suspected leak](./reference/security.md#suspected-leak). |
| **Accounts** | Add people, choose their role, set up [single sign-on](./accounts.md). |
| **API tokens** | Give access to a script, CI or an [AI assistant](./mcp.md). |
| **Connections** | Add bots, buckets, registries and accounts once, then assign them to servers. [Types](./reference/connections.md). |
| **Integrations** | Connect [GitHub](./hosting.md#github) and Cloudflare. |
| **Notifications** | Choose where each server sends its alerts. |
| **Status pages** | Publish the state of your services. |
| **Address** | Move the dashboard to your own domain. |
| **Backup** | [Back up the dashboard](./hosting.md#what-to-back-up). |
| **Retention** | Choose how long servers keep logs, deployments and statistics. |
| **Capabilities** | See what your agents support. |
| **Appearance** | Choose the theme. |
| **About** | See the version and update the dashboard. |

## Status pages

A public page that says whether your services are up, with the last 30 days and the incidents.

1. Open *Settings, Status pages* and create one.
2. Choose the services and the names visitors will see.
3. Publish it. Its address is `/status/<name>` on your dashboard.

**Visitors see** the title, your message, the names, the uptime and the times of incidents. They never see a server, a project, a version or the cause of a failure. They do see the address of your dashboard.

Good to know:

- Only containers can be on a page. One counts as down after three failed checks in a row, 15 seconds apart, or when [visitors cannot reach its site](./reference/notifications.md#a-site-visitors-cannot-reach) for three minutes.
- A service you stop is shown as down.
- When a server does not answer, its services show *Not known*.
- The page is only up when the dashboard is. `KEELSON_ALLOWED_IPS` applies to it too.

## Links in alerts

A link in an alert opens the right page. If you are signed out, you sign in first and land on it.
