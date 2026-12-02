# UI guidelines

Rules for the dashboard's screens, for anyone changing them. The dashboard is what the operator opens during an incident, so it should be dense, quick and honest about state. It is also what a person meets on the first day, so the way in must be easy, calm and good to look at.

## Principles

0. Made for a person. Setup and configuration screens are for a human, not for a machine: nothing is asked that Keelson can find out, detect or generate itself. Nobody has to copy a value from one site and paste it into a field; the integration talks to the provider's API, asks for one approval and fills the rest. Choices come as pictures, names and presets, not as bare text fields. The detailed form exists, folded under *Advanced*, for the person who wants every field. A screen that is hard to understand or ugly is a defect like a bug.
1. State first. The top of a page says whether things are fine. Every resource has a live status (running, deploying, degraded, down, unknown). When data is stale or a stream is lost, the page says so instead of showing old values as current.
2. Show the cause. An error says what failed, why, and what to try. A deployment failure links to its log. No bare "Something went wrong".
3. Every action answers: a pending state on the control itself, a toast with the outcome, a link to what was created.
4. Production-affecting actions (deploy, roll back, restore, delete) show what will change first (diff, versions, affected domains). Irreversible ones ask you to type the resource's name.
5. Render the first paint on the server. Use skeletons shaped like the final content (no spinners, no layout shift), streams instead of polling, and optimistic updates only where the outcome is certain.
6. Everything is reachable from the command palette and shortcuts, and the main incident actions (see status, view logs, roll back) work on a phone.
7. Colour carries meaning (status, diff, danger), not decoration. Motion is under 150 ms and respects `prefers-reduced-motion`.

## Information architecture

The left sidebar is organised around projects. One entry is lit for any path. A page about something a project owns (a service, a deployment) lights Projects, not Servers: the shell reads the owning project from the page's breadcrumb (`Projects > shop > web > Deployment …`, see `projectOfCrumbs` in `lib/nav-core.ts`). Pages that only concern a machine (a server's tabs, its jobs and databases lists, its configuration) keep the Servers highlight and a breadcrumb that starts at Servers. A breadcrumb starts at its section (Projects, Servers, Settings), never at Home.

The top bar holds, from the left: the sidebar toggle, the search box (it opens the command palette), the live indicator (*Live*, *Connecting…*, *Reconnecting…* or *Stale since 14:02*: one quiet sign for whether the pages follow the servers), the notifications bell and, only when `KEELSON_STEP_UP=on`, the padlock that unlocks sensitive changes. The footer of the sidebar has Connections, Settings, the account menu (theme, a link to these docs, sign out) and the dashboard's version, with *Update available* when a newer release is known.

| Entry | Route | Contents |
|---|---|---|
| **Home** | `/` | The matrix of projects (rows) by environments (columns): in each cell a status dot, the version that serves and since when. A cell that is not fine says why in one line under it, and a server that does not answer shows as *Not answering* with when it last did, so nothing is hidden. Rows with a problem come first. Below, *Recent activity* (the last five deployments and failed job runs of the last 24 hours) with links to the failures and to the whole feed. No servers: one sentence and *Add server*. |
| **Projects** | `/projects`, `/projects/new`, `/projects/[project]/…` | The list (state, environments with their dots, latest deployment, servers) and the project page. Under the entry, a live list of projects with the dot of their worst environment, which can be folded away, and *New project*. |
| **Environments** | `/environments` (`?project=`) | Which version runs where: a row per service, a column per environment, a quiet line on the cells that differ from production and the *Promote* that would align them. Previews are listed below. |
| **Servers** | `/servers`, `/servers/new`, `/servers/[id]/…` | The list (state, agent version, number of services, last answer; the ones that need a look first), *Add server* and the pages of a server. Under the entry, a live list of servers with status dots. Infrastructure only. |
| **Delivery** | `/delivery` (`?range=`) | The four delivery measures for the fleet over 24 hours, 7 days or 30 days, with a line per server. |
| **Activity** | `/activity` | One feed, newest first, of deployments, job runs, backups, alerts, changes made through the dashboard, the API or a CI workflow, and security events. Filters live in the URL (`?kind=`, `?server=`, `?project=`, `?service=`, `?actor=`, failed only, period). A server that does not answer is a row, and a server whose history cannot be read is named in a notice. |
| **Connections** (footer) | `/settings/connections` | The library of connections (`<type>/<name>`), added once and assigned to servers. |
| **Settings** (footer) | `/settings` and a sub-nav | Overview, Security, API tokens, Connections, Notifications, Retention, Capabilities, Backup. The overview shows where each section stands in one line, the notifications of each server, and *About* (versions and the update). GitHub and Cloudflare are connections of the dashboard's own scope (`github/<name>`, `cloudflare/<name>`), set up on the guided page `/settings/integrations`. |

A **project page** has a header (name, state, the repository it is built from) and tabs, each a route and each rendering only its own data: Services (`/projects/[project]`), Environments, Routes, Resources, Connections, Configuration, Activity. A tab carries a count and a dot where something needs a look. When several servers hold the project, a server picker keeps `?server=` from tab to tab.

A **service page** (`/projects/[project]/services/[service]?env=`) has two tabs, Overview and Configuration, and an environment switch: the same service has one page per environment. The header carries the actions (Deploy, and a menu with Roll back, Promote, Start, Restart, Stop). A **deployment page** (`/deployments/[id]`) shows the summary, the steps, the log and the facts, with its actions.

A **server page** has tabs Overview, Proxy, System, Observed and Settings; a machine that only builds has Overview, System and Settings. A tab carries a count and a dot where the attention model has items for it (Observed: how many containers; Proxy: out of sync). The server's containers (`/containers`), jobs, databases and one-container pages, its configuration (`server.yaml` as text, with versions), *Update the agent* and *Uninstall the agent* have no tab bar.

The attention model is `lib/attention-core.ts`. It is the one answer to "is everything fine, and if not, what and where": a list of items, each with a severity (critical, warning, info), a kind (unreachable agent, disk, memory, load, full build queue, service, failed deployment, approval, connection, job, backup, proxy), the server and subject, a message with the cause the agent gave, and the links that lead to it. Home's cells, the server pages, the tab dots and the sidebar dots read it, so they cannot disagree. Its rules:

- A server that does not answer is one item, and what it last said is shown as unknown, not as fine.
- A deployment that failed or was rolled back is flagged for 24 hours (the agent sent its notification when it happened, and the previous version serves). A failed rollback is flagged until something else serves.
- A service stopped on purpose raises nothing. A machine that only builds is not part of the judgement: a closed laptop is not an incident.
- A deployment that waits for a decision, and a connection a service uses that the server does not hold in full, are items.

The bell is separate: `lib/inbox-core.ts` derives *notifications* (a failed or rolled-back deployment, a deployment that waits for approval, a service down, degraded or blocked, an unreachable agent, a failed backup or restore test, a proxy out of sync) over the last 7 days. A condition that lasts is one item whose start the dashboard remembers, and it stays in the list, quiet, once it ends. A successful deployment is not a notification. The Activity feed is the record of everything, and the bell is what the operator should know.

## ## Foundations

| Area | Choice |
|---|---|
| Components | [shadcn/ui](https://ui.shadcn.com) on Radix primitives and Tailwind v4. The source is copied into the repo. Hand-written components move to it, not kept alongside. |
| Tokens | CSS variables for colour (semantic: `card`, `border`, `muted`, `accent`, `success`, `warning`, `destructive`, `info`; each status colour has a `-text` shade that passes WCAG AA on its theme's background) and one radius. Warm paper-and-ink neutrals with no tint of blue, in a light and a dark theme from the same tokens, following the system preference with a manual switch. Separation comes from hairline borders, not from filled surfaces or shadows. Small text (errors, help, status words) uses the `-text` shade, never the plain one. One focus ring everywhere (`ring-[3px] ring-ring/50`, `FOCUS_RING` in `components/layout.tsx`). |
| Type | Geist Sans and Geist Mono only, tabular numbers in tables and metrics, mono for identifiers (versions, digests, hosts). Page titles are `text-2xl font-semibold`; section headings `text-sm font-medium`. No display face, no uppercase or letter-spaced labels. |
| Colour | Ink on paper. One restrained accent (`--brand`, petrol) marks focus, links and the current place, and is never a state. Colour otherwise means state only: success, warning, destructive; `info` is slate, so the interface contains no blue. A healthy state is plain text; only a state that needs a look colours its word. The pages before a session (`AuthShell`) are on the plain page like the rest. The logo files and their colours are in [brand](./brand/README.md). |
| Look | A calm ledger: a page is a title and sections; a section is a small heading over a list with hairline dividers, inside at most one bordered container. No cards in cards, tiles, hero figures, orbs, gauges, gradients, glows, blur or shadows. State is a dot and a word (`StatusBadge`), `Badge` is for counts and short labels. Things that need attention are a plain list at the top and absent when empty. One primary action per page region. The steps of a deployment are a quiet vertical timeline. |
| Icons | lucide, one stroke weight. `lib/icons.ts` maps each concept (project, server, service, environment, connection, job, database, history, configuration, settings, secret...) to one icon. The sidebar, the palette, empty states and buttons take it from there, so a concept keeps its icon everywhere. |
| Command palette | `cmdk` with our own ranking (`lib/palette-core.ts`): pages, projects and each project's tabs (`shop › Routes`), services, environments, servers, connections, the hosts of routes, and the actions that apply to them (deploy, roll back, promote, review a deployment that waits for approval; New project, Add server). An action only navigates to the page with its dialog already open (`?deploy=1`, `?rollback=1`, `?promote=1` on a service's page), so the palette never changes anything itself. It also switches the theme, opens the notifications and the shortcut list, and signs out. Recent choices are kept in the browser, and what concerns the current page comes first. Opens with `⌘K` / `Ctrl+K`. |
| Shortcuts | `g` then `h` `p` `e` `s` `a` `c` go to Home, Projects, Environments, Servers, Activity, Connections; `?` lists them. They are inactive while typing in a field, with a modifier held or while a dialog is open. |
| Feedback | `sonner` toasts, inline errors next to the field, and a notice (`Notice`, on `Alert`) only for page-wide conditions. A `Notice` is a hairline box whose icon and title carry the tone (danger, warning); `info` stays neutral. |
| Code and config | CodeMirror 6 for YAML, with a side-by-side diff between versions of a file. Monaco is avoided for its weight. |
| Charts | Small SVG sparklines and a light time-series chart for CPU and memory. No charting library until a screen needs one. |
| Data | Server components for the first paint. SSE for live status, logs and stats, with automatic reconnection and a visible "reconnecting" state. |

## Patterns

- **Lists** are dense tables or ledgers: status dots, relative times (`3 min ago`) that show the absolute time on hover, copy buttons on digests and ids, truncation with a tooltip, and row actions in a menu. A cause is a muted line under the thing it is about, in the tone of its status only when it needs a look.
- **Deployments** show their steps as a timeline: fetch the source, before the build, build, before activation, activate, verify it is healthy, after activation, live. A step that failed is open with what the engine said, and the ones never reached are muted. The log sits below, grouped by step and streamed while the deployment runs. A deployment that went well is one line (the number of steps and how long they took) until the reader opens it. One that did not go out says why, at which step, and what still serves. A deployment that waits for a decision shows who is asked and the approval controls above the steps. The same components serve the live view and the history.
- **Actions** lead with one button for the state of the thing (Approve while a deployment waits for a decision, Cancel while it runs, Roll back or Retry once it is over), and the rest sit in a menu. An action that cannot be used is disabled with its reason in the menu item or a tooltip ("There is no earlier version to go back to", "Read-only server").
- **Forms** use one set of primitives (`components/forms/fields.tsx`): every field is a `FieldShell`/`TextField`/`SelectField`... with its label, help and error tied to the control by `aria-describedby` and `aria-invalid`. Mark the minority: in forms where nearly every field is needed (login, tokens, connections, a server) the exceptions say "(optional)", and in long forms where most fields have a default the exceptions say "(required)". Fields validate as you type against the same rules as the agent, list every error at once on submit (`noValidate`, no browser bubbles), and never lose input on failure. Secrets are write-only: a "set" state with a replace action (`WriteOnlySecretField`). Form and settings cards use `FormCard`.
- **Files** (a project's, the server's) are edited as text in CodeMirror. The agent checks the text as you type and the issues are marked on their lines. A save is refused when the file changed under the editor, with the choice to reload or to save the draft over it. Warnings need a second *Save anyway*. Every version is kept, can be compared with the file in force (side-by-side diff) and restored. A file on disk that the agent refuses is said so, and the last good version keeps running.
- **New project** is one flow with three doors (a repository, an image, a file you already have) that all end at the project file, shown as text and checked before anything is written.
- **Unlocking.** With `KEELSON_STEP_UP=on`, a change that makes a server run something else or reach somewhere else asks for the password and the second factor again, through the padlock or the dialog of the action. Deploying, rolling back, promoting and approving never do.
- **Empty states** (`EmptyState`) are titled "No <things> yet", say in one sentence what the thing is or how to get one, and offer at most one next action. Inside a card they stand as they are. Alone on a page or in a section they are `bordered`. A missing value inside a table cell or a definition is plain muted text, not a badge.
- **Responsive**: the sidebar collapses to a drawer under 768 px and to icons on request. Tab bars scroll sideways with the current tab in view, and tables keep their status and primary action visible.
- **Layout primitives** (`components/layout.tsx`) replace local copies: `PageSection` (titled block with an action), `DefinitionItem`/`DefinitionList` (term and value), `SegmentedNav` (pills that navigate), `InlineLink` (the link style of running text and cells), `TableCard` (the one table card: edge-to-edge table, inset first and last cell, optional title row) and `FormCard`.
- **Live data**: pages render on the server, then `LiveRefresh` re-renders them when the dashboard's stream says something changed on a server the page is about. Logs and stats stream on their own, with the top bar's indicator saying when the connection is lost.
- **Loading and errors**: every route has a `loading.tsx` whose skeleton has the geometry of the real page (`TableCardSkeleton` is a `TableCard`). A skeleton root is `role="status"` with a label. The project tabs, the service pages and the server tabs have their own `error.tsx`, so a failing page keeps its header and tab bar. A server that does not answer is said in place (*Not answering*, *Can't tell*), never as an empty list. Pages about one named thing set `generateMetadata` (`lib/metadata.ts`), so browser tabs differ.

## Glossary and copy rules

Use one word per thing, in the UI, the docs, errors and the API.

| Term | Means |
|---|---|
| **Project** | A product: its services, environments and routes, declared in one file. |
| **Service** | What a project runs: a container, static files, files published somewhere, a scheduled job or a database. |
| **Environment** | Where a project runs: production, staging, or a preview (`pr-12`). The same service has one instance per environment. |
| **Deployment** | One attempt to put a version of a service in service, with its steps and log. |
| **Connection** | A reusable credential or destination, named `<type>/<name>` (`telegram/ops`). |
| **Route** | A host, with its restrictions, and where it goes. |
| **Secret** | A write-only value a service reads. |
| **Server** | A machine running a Keelson agent. |
| **Build machine** | A computer that connects out and builds images but serves nothing; shown as *Build on <name>*. |
| **Configuration** | The file behind a project or a server ("Edit the file" in a project's Configuration tab). |
| **Settings** | The dashboard's own: who can sign in, what can call its API, the outside services it talks to; a server's *Settings* tab is how the dashboard reaches it. |

Verbs:

- **Edit** for rows and pages, **Add** to create inside a container (Add server), **New** to create a top-level thing (New project).
- The three verbs of shipping mean the same everywhere (buttons, dialogs, toasts, palette, notifications, docs). **Deploy** puts a version into service: a chosen image tag or digest, a version or a commit. Where the service builds from source, the build is part of Deploy. **Roll back** is the verb ("rollback" only as a noun in a status). **Promote** deploys what serves in one environment to another.
- **Run now**, **Back up now**, **Restore**.
- **Remove** for things whose runtime survives (remove a server), **Delete** for data and files.

A server without a deploy secret is a **Read-only server**. The UI never says "needs the deploy secret". A failure says in one sentence what still serves.

Copy is in English, in sentence case, with no emojis and no trailing period on toasts and button labels. Status words come from one table in `lib/status-core.ts`. Times are always `RelativeTime`, with the absolute time on hover and focus.

## Checks before merging a screen

1. Look at it in a browser at 1440, 768 and 390 px wide, in light and dark themes.
2. Run an automated accessibility check (axe) on the page and go through its main flow with the keyboard only.
3. See the loading, empty, error and stream-lost states at least once.
4. Check there is no layout shift between skeleton and content (skeletons use the same `TableCard`, `FormCard` and `PageHeader` geometry as the page).

Formatters, state mapping and the signed actions have unit tests. Visuals are reviewed by eye and not pinned by tests.
