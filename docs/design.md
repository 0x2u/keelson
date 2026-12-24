# UI guidelines

The dashboard's interface: its layout, its building blocks and the rules every page follows. The components live in `dashboard/components/ui` (primitives), `dashboard/components/kit` (patterns shared by every area) and `dashboard/components/shell` (the sidebar, the dock, the palette, the backdrop). The tokens are in `dashboard/app/globals.css`.

## Simple first

A page answers one question before anything else: is this fine, and if not, what is wrong? The rest is one step deeper.

- **Say it once.** A fact shows in one place of a page. What the header says (the state, the version) is not repeated under it.
- **What is fine is short.** A thing that runs well gets a line. A section that only has good news (a proxy in sync) does not show; the page that is about it still says so.
- **Detail is one click away, and the way there is visible**: a tab for a subject (*Metrics*, *Logs*), a fold for more of the same (`Disclosure`: `card`, `section` or `inline`), the page of the thing for all of it. The line that is folded sums up what is in it. A fold that people keep open remembers it (`remember`).
- **What people come for stays in reach.** Simple does not mean hidden: the log and the controls of a container are on its line in the project and at the top of its service, not only on the server's page.
- **Never fold a problem.** What needs a look is out in the open, before the lists.
- **A description earns its line.** A section has one only when its title does not say enough.

## Look

The interface is called Graphite: a desktop, not a web page. Neutral greys, windows with continuous corners and soft shadows, one accent, and the things you run drawn as application tiles.

- **Two themes, equal.** Dark and light have the same layers and pass the same contrast. The user picks Light, Dark or System; the default is Dark.
- **Layers are tints.** The page is the *canvas*; cards (`bg-card`) are *surfaces* that let a little of the backdrop through, edged by a hairline and lifted by a wide soft shadow. *Raised*, *raised-strong* and the lines are tints of white (dark) or black (light), so they read right on any surface. Inputs and code are *sunken*. What is chosen sits on a *knob*: the current page in the sidebar, the current tab.
- **Glass is for what floats**: the sidebar, the dock, menus, dialogs, sheets and the palette (the `glass` utility over `bg-glass` or `bg-overlay`). A card is translucent but never blurs what is behind it. `prefers-reduced-transparency` makes all of them solid.
- **The backdrop** (`components/shell/backdrop.tsx`) is two ribbons drawn as SVG gradients, out of focus, still and under everything. The blur is painted once, on a layer that never changes. Nothing that carries meaning is on it alone: text on the bare canvas is a title or a caption.
- **One accent, the user's choice** (`accent`): blue by default, purple, pink or graphite, set by `data-accent` on `<html>`. It marks the primary action, focus, the current page, links, and levels and series that are simply fine. Never a state: no accent is green, amber or red.
- **State colours are for state only**: success (live, succeeded), warning (degraded, needs a look), danger (down, failed), info (in motion), neutral (stopped, unknown). Each has a solid (dots, bars), a `-soft` fill (badges, callouts) and a `-text` shade that passes WCAG AA. A colour never carries a state alone: a word or a label goes with it.
- **Tiles** (`AppTile`) stand for a thing with a name: a project (its initial), a server (its icon). One size in lists, one in page headers, one in the sidebar, with the state as a dot in the corner. A tile is never decoration: a section, a setting or a figure has none.
- **Terminals stay dark** in both themes (`term` tokens): logs, live or past.
- **Type**: Inter (UI), JetBrains Mono (versions, digests, hosts, commands, logs), both served by the dashboard. Base 14 px. Page titles 28 px bold; section titles 15 px; card titles 14 px; body 13–14 px; labels 12 px, in sentence case. Numbers that change or line up use `tabular`.
- **Shape**: controls `rounded-md`, cards `rounded-xl`, dialogs `rounded-2xl`; badges are pills. Where the browser has `corner-shape` the corners follow a superellipse, elsewhere they are plain arcs. Spacing on a 4 px grid; sections 40 px apart (`PageBody`), cards 12 px apart.
- **Motion** is functional only and ends softly (`ease-glide`): overlays grow in from 94%, sheets slide, a live dot ripples, skeletons shimmer. Pages and sections do not animate in, cards do not lift on hover. `prefers-reduced-motion` turns it off.
- **Not done here**: glows and coloured shadows, gradient text, all-caps tracked labels above titles, arrows on buttons and links (an arrow stays where it means something: *becomes*, a route, a pipeline), marketing copy.

## Layout

`components/shell/sidebar.tsx` holds all the navigation:

- **On a wide screen** it is a panel at the left: the mark, the live indicator, the padlock (when `KEELSON_STEP_UP=on`) and the notifications; search (`⌘K`); the pages of the fleet; the servers and the projects, each with its state; the settings; the account menu. What is open shows its own pages under it, with their counts and attention dots (the page gives them through `<ProjectTabBadges>`). The pages used less often (`more` in `lib/nav-core.ts`) are behind *More*, except the one that is open and one that needs a look. A list stops at eight and always has the one that is open (`sidebarItems`).
- **On a narrow screen** a bar at the top has the name of where you are, search, notifications and the account; the pages of the open project, server or settings are a row under it; the pages of the fleet are a dock at the bottom.

The scope comes from the address (`lib/nav-core.ts` `scopeOf`). A page whose address does not say its project (a deployment) renders `<ScopeOwner project=…>`. The content is one column, at most 1280 px wide with its margins.

The accent and the backdrop are cookies the root layout reads (`lib/appearance-core.ts`), so the first paint is right; the theme is `next-themes`.

## Pages

- A page starts with `PageHeader`: the title, its state badge beside it, one line of facts (`MetaItem`), and the page's actions at the right (one `primary`). A project, a server and a service have their tile (`icon`); other pages have none. No eyebrow. Pages under a scope do not repeat the scope's pages, which are in the sidebar; a page deeper than a tab (a service, a deployment, a job) shows `crumbs`.
- The body is `PageBody` (sections 40 px apart). A `Section` has a title, an optional line under it and its actions; its content is cards, tables or a grid of cards.
- Lists of things are tables in a card (`Table`, `RowLink` makes the whole row a link) or grids of cards (`Card interactive` with a `RowLink`; hover only changes the background). Facts are `Facts`/`Fact` or `FactRows`. Numbers that matter are `Stat` cells in a `STAT_GROUP` (in the fold of the day on Home, a widget each), with a `Sparkline`, `Bars` or `Meter` when there is a series or a level. Tabs, ranges and short choices are segmented controls (`components/ui/segments.ts`).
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

- Everything works with the keyboard; focus is always visible (a ring in the accent).
- Icons that carry meaning have a label; decorative ones are `aria-hidden`.
- Live regions are polite and only for state changes (a stream's state, a toast), never for streamed content.
- Contrast passes WCAG AA in both themes and with every accent: text on state colours uses the `-text` shades.
