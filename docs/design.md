# UI guidelines

The dashboard's interface: its layout, its building blocks and the rules every page follows. The components live in `dashboard/components/ui` (primitives), `dashboard/components/kit` (patterns shared by every area) and `dashboard/components/shell` (the header). The tokens are in `dashboard/app/globals.css`.

## Look

- **Dark first.** Dark is the reference theme; light mirrors it. The user picks Light, Dark or System in the account menu (the default is Dark).
- **Layers, then hairlines.** The page is the *canvas* (navy-tinted grey, never pure black or white); cards are *surfaces* one step off it, edged by a hairline (`--line`) and lifted a hair (a faint grey shadow in light, a faint top highlight in dark: depth, never colour); nested or hovered things are *raised*; inputs and code are *sunken*; menus and dialogs are *overlays*, the only thing with a real shadow. Numbers side by side share one block split by hairlines (`STAT_GROUP`), not one card each.
- **One accent, keel cyan** (`accent`): the primary action, focus, the current tab, links. Never a state, never a decoration.
- **State colours are for state only**: success (live, succeeded), warning (degraded, needs a look), danger (down, failed), info (in motion), neutral (stopped, unknown). Each has a solid (dots, bars), a `-soft` fill (badges, callouts) and a `-text` shade that passes WCAG AA. A colour never carries a state alone: a word or a label goes with it.
- **Type**: IBM Plex Sans (UI), IBM Plex Mono (versions, digests, hosts, commands, logs). Base 14 px. Page titles 24 px semibold; card titles 14 px; body 13–14 px; labels 12 px, in sentence case. Numbers that change or line up use `tabular`.
- **Shape**: small radii (controls 4 px, cards 6 px, dialogs 8 px); badges and chips are rectangles, only dots, avatars and progress bars are round. Spacing on a 4 px grid; sections 40 px apart (`PageBody`), cards 16 px apart.
- **Motion** is functional only: overlays pop in (140 ms), a live dot ripples, skeletons shimmer, spinners turn. Pages and sections do not animate in, cards do not lift on hover. `prefers-reduced-motion` turns it off.
- **Not done here**, because it is decoration and reads as generated: gradients (fills, text, washes), glows and coloured shadows, grid or radial backdrops, translucent blurred bars, an icon in a tinted square beside every title, all-caps tracked labels above titles, arrows on buttons and links (an arrow stays where it means something: *becomes*, a route, a pipeline), purple accents, marketing copy.

## Layout

Every signed-in page has the same header (`components/shell/header.tsx`):

- **First row**: the Keelson mark (the Overview), then the *scope* when the page belongs to one: a project or a server, with its status dot and a switcher to the others (and *All projects*, *New project* / *All servers*, *Add server*). At the right: search (`⌘K`), the live indicator, the padlock (when `KEELSON_STEP_UP=on`), the notifications and the account menu (theme, settings, shortcuts, documentation, version and update, sign out).
- **Second row**: the tabs of the scope. The fleet: Overview, Projects, Servers, Environments, Activity, Delivery, Settings. A project: Services, Environments, Routes, Resources, Connections, Configuration, Activity (with counts and attention dots the page gives through `<ProjectTabBadges>`). A server: Overview, Containers, Jobs, Databases, Proxy, System, Observed, Configuration, Settings (a build machine: Overview, System, Settings).

The scope comes from the address (`lib/nav-core.ts` `scopeOf`). A page whose address does not say its project (a deployment) renders `<ScopeOwner project=…>`. The content is one column, at most 1320 px wide.

## Pages

- A page starts with `PageHeader`: the title, its state badge beside it, one line of facts (`MetaItem`), and the page's actions at the right (one `primary`). No eyebrow, no icon: the scope in the header already says what kind of thing it is. Pages under a scope do not repeat the scope's tabs; a page deeper than a tab (a service, a deployment, a job) shows `crumbs`.
- The body is `PageBody` (sections 40 px apart). A `Section` has a title, an optional line under it and its actions; its content is cards, tables or a grid of cards.
- Lists of things are tables in a card (`Table`, `RowLink` makes the whole row a link) or grids of cards (`Card interactive` with a `RowLink`; hover only changes the background). Facts are `Facts`/`Fact` or `FactRows`. Numbers that matter are `Stat` cells in a `STAT_GROUP`, with a `Sparkline`, `Bars` or `Meter` when there is a series or a level. Icons sit inline at text size, in the text colour or a state's `-text` colour, never in a tile.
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

- Everything works with the keyboard; focus is always visible (the iris ring).
- Icons that carry meaning have a label; decorative ones are `aria-hidden`.
- Live regions are polite and only for state changes (a stream's state, a toast), never for streamed content.
- Contrast passes WCAG AA in both themes: text on state colours uses the `-text` shades.
