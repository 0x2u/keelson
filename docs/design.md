# UI guidelines

The dashboard's interface: its layout, its building blocks and the rules every page follows. The components live in `dashboard/components/ui` (primitives), `dashboard/components/kit` (patterns shared by every area) and `dashboard/components/shell` (the sidebar, the palette, the notifications). The tokens are in `dashboard/app/globals.css`.

## Simple first

A page answers one question before anything else: is this fine, and if not, what is wrong? The rest is one step deeper.

- **Say it once.** A fact shows in one place of a page. What the header says (the state, the version) is not repeated under it.
- **What is fine is short.** A thing that runs well gets a line. A section that only has good news (a proxy in sync) does not show; the page that is about it still says so.
- **Detail is one click away, and the way there is visible**: a tab for a subject (*Metrics*, *Logs*), a fold for more of the same (`Disclosure`: `card`, `section` or `inline`), the page of the thing for all of it. The line that is folded sums up what is in it. A fold that people keep open remembers it (`remember`).
- **What people come for stays in reach.** Simple does not mean hidden: the log and the controls of a container are on its line in the project and at the top of its service, not only on the server's page.
- **Never fold a problem.** What needs a look is out in the open, before the lists.
- **A description earns its line.** A section has one only when its title does not say enough.

## Look

Flat, neutral and dense: a tool that is open all day. The content has the contrast; the frame around it stays quiet.

- **Two themes, equal.** Dark and light have the same layers and pass the same contrast. The default follows the system; *Settings, Appearance* fixes one. There is nothing else to customise.
- **Two layers and a line.** The page is the *canvas*, what is on it is a *surface* (`Card`) edged by a hairline. *Raised* and *raised-strong* are tints of white (dark) or black (light) for hover and for what is selected; *sunken* is for table headers, inputs and code. Nothing is translucent, and only what floats (menus, dialogs, sheets, the palette) has a shadow.
- **Grey first.** The primary button is black on white, or white on black. One blue (`accent`) marks links, focus, a choice in a form and the series of a chart, and nothing else.
- **State colours are for state only**: success (live, succeeded), warning (degraded, needs a look), danger (down, failed), info (in motion), neutral (stopped, unknown). A state that is fine is a dot and a word; one that needs a look is a badge with a fill (`StatusBadge` decides). In the sidebar a thing that is fine has no dot at all. Each colour has a solid (dots, bars), a `-soft` fill and a `-text` shade that passes WCAG AA. A colour never carries a state alone: a word or a label goes with it.
- **Tiles** (`AppTile`) are the initial of a project or the icon of a server, in a page header and in the switch of the sidebar. Lists have none.
- **Terminals stay dark** in both themes (`term` tokens): logs, live or past.
- **Type**: Inter (UI), JetBrains Mono (versions, digests, hosts, commands, logs), both served by the dashboard. Base 14 px. Page titles 20 px semibold; section titles 14 px; body 13–14 px; labels and table headers 12 px, in sentence case. Hierarchy comes from weight and grey, not from size. Numbers that change or line up use `tabular`.
- **Shape**: controls `rounded-md`, cards and dialogs `rounded-xl`, badges `rounded-sm`. Sections are 28 px apart (`PageBody`); everything in a card starts at the same inset (`px-4`), so the lines of a page share one left edge.
- **Motion** is functional only: overlays fade in fast, sheets slide, a live dot ripples, skeletons shimmer. Pages and sections do not animate in, nothing lifts on hover. `prefers-reduced-motion` turns it off.
- **Not done here**: gradients, glass, glows and coloured shadows, icons in coloured circles, grids of cards where a table says more, all-caps tracked labels, arrows on buttons and links (an arrow stays where it means something: *becomes*, a route, a pipeline), marketing copy.

## Layout

`components/shell/sidebar.tsx` holds all the navigation, and it follows where you are:

- **On the pages of the fleet** it lists them, then the projects and the servers with a dot for the ones that are not fine. A list stops at eight (`sidebarItems`).
- **Inside a project, a server or the settings** it shows only the pages of that one thing, under headings (`group` in `lib/nav-core.ts`), with their counts and attention dots (the page gives them through `<ProjectTabBadges>`). *Overview* leads back, and the name at the top is a switch to another project or server. Every page is in the list: none is behind a *More*.
- **Always there**: the live indicator, the padlock (when `KEELSON_STEP_UP=on`), the notifications and the search (`⌘K`) at the top; the settings and the account at the bottom.
- **On a narrow screen** a bar at the top has the name of where you are, search, notifications and the account, with the pages of what is open as a row of tabs under it; the pages of the fleet are a bar at the bottom.

The scope comes from the address (`lib/nav-core.ts` `scopeOf`). A page whose address does not say its project (a deployment) renders `<ScopeOwner project=…>`. The content is one column, at most 1240 px wide with its margins. The theme is `next-themes`.

## Pages

- A page starts with `PageHeader`: the title, its state badge beside it, one line of facts (`MetaItem`), and the page's actions at the right (one `primary`). A project, a server and a service have their tile (`icon`); other pages have none. Pages under a scope do not repeat the scope's pages, which are in the sidebar; a page deeper than a tab (a service, a deployment, a job) shows `crumbs`.
- The body is `PageBody` (it spaces the sections). A `Section` has a title, an optional line under it and its actions; its content is cards, tables or a grid of cards.
- Lists of things are tables in a card (`Table`; `RowLink` makes the whole row a link), with the columns that matter less left out on a narrow screen. A grid of cards (`Card interactive` with a `RowLink`) is for a few things to choose from, not for a list. Facts are `Facts`/`Fact` or `FactRows`. Numbers that matter are `Stat` cells in a `STAT_GROUP`, one strip divided by hairlines, with a `Sparkline`, `Bars` or `Meter` when there is a series or a level. Pages of one thing are tabs with a line under the current one (`TabLinks`); ranges, environments and short choices are segmented controls (`components/ui/segments.ts`).
- Every page has a `loading.tsx` with the shape of what comes (`PageSkeleton` or closer), and pages that can fail an `error.tsx` (`RouteError`).
- A server that does not answer is said where its data would be (*Not answering*, with when it last answered), never shown as an empty list. Nothing to show is an `EmptyState` that says why and what to do.
- Pages keep themselves current with `<LiveRefresh servers slices>`: no polling, no "updated" timestamps.

## Actions

- Every action that changes a server uses `GatedButton` (a read-only server disables it with *Read-only server*), confirms through `ConfirmDialog` when it is irreversible (typing the name for destructive work on a named thing), runs through `useOpAction`, and reports with a toast (`useOpenOutcome` opens what it started, a deployment's page). Errors show in place with `ActionError` (it offers *Unlock* for a step-up refusal); outside the surface, `toastActionError`.
- One primary action per surface. Destructive actions are `danger` (or `danger-ghost` when they are not the point of the surface) and say what they will change before they run.
- A control that cannot be used is disabled with its reason (`DisabledWithReason`), never hidden when its absence would be confusing.

## Forms

- Every field is a `Field` (label, control, hint, error) or one of its ready forms: `TextField`, `TextAreaField`, `SelectField`, `SecretField` (write-only: *Set* with *Replace*), `SwitchField`, `CheckboxField`; choices are `Segmented` (a few short options) or `ChoiceCards` (a few options that need a sentence).
- A form validates as a whole (`noValidate`) and shows every error at once. It marks the minority: `optional` where most fields are needed, `required` where most have defaults.
- Secrets are never shown back. A value shown once (a token, a recovery code) is in a `CopyField` or a `CodeBlock` with copy.

## Words

- Sentence case everywhere. Name the thing and what happens: *Deploy v2.4.1 to production*, not *Submit*.
- Say what is wrong and what to do about it, in one line where it shows.
- Times are relative (`RelativeTime`, the exact time on hover); durations are short (`1m 12s`).
- Keyboard: `⌘K` (Ctrl K) opens the palette, `g` then a letter goes to a page, `?` lists the shortcuts.

## Accessibility

- Everything works with the keyboard; focus is always visible (a blue ring).
- Icons that carry meaning have a label; decorative ones are `aria-hidden`.
- Live regions are polite and only for state changes (a stream's state, a toast), never for streamed content.
- Contrast passes WCAG AA in both themes: text on state colours uses the `-text` shades.
