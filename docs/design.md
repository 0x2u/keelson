# UI guidelines

For contributors: the rules every page of the dashboard follows.

| Where | What |
|---|---|
| `dashboard/components/ui` | Basic parts |
| `dashboard/components/kit` | Patterns shared by several pages |
| `dashboard/components/shell` | Sidebar, search, notifications |
| `dashboard/app/globals.css` | Colours and fonts |

## A console, not a report

People come to run servers. The first page (`components/console`) lets them pick, act and see the effect in one place.

- **Nothing moves under the hand.** A list keeps its order when a state changes.
- **A control says its effect** before the dialog that asks: *Back to v2.4.0*, *A few seconds down*.
- **A control that cannot be used stays in place**, with its reason.
- **Normal is grey.** On a screen where all is well, colour only shows what is chosen and what is under way.
- **The effect shows where the action was pressed** (`StayHere`).
- **The status line** (`status-line.tsx`) has the servers, the alarms and what is under way, on every page.
- **Monospace is for what a machine wrote.** There is no fake terminal.

## Simple first

A page first answers: is this fine, and if not, what is wrong?

- **Say it once.** What the header says is not repeated under it.
- **What is fine is short.** A section with only good news does not show.
- **Detail is one click away**, and the way there is visible: a tab, a fold (`Disclosure`) or the page of the thing.
- **What people come for stays in reach**, such as the log and the controls of a service.
- **Never fold a problem.**
- **A section has a description only when its title is not enough.**

## Look

Cool grey equipment, thin lines, dense. Made to stay open all day.

- **Two equal themes**, dark and light. The default follows the system.
- **Three layers:** *chassis* (the frame), *canvas* (the page), *surface* (what is on it). *Raised* is for hover and selection, *sunken* for inputs and code.
- **Only what floats has a shadow.** Nothing is translucent.
- **One blue** (`accent`) for what is picked, focus, links, what is under way and charts. The primary button is black on white, or white on black.
- **State colours are for states only.** Each has a solid shade, a `-soft` fill and a `-text` shade that passes WCAG AA.
- **Each state has a shape** (`StatusDot`), and a word with it:

  | Shape | Meaning |
  |---|---|
  | Disc | Fine |
  | Triangle | Needs a look |
  | Square | Down |
  | Diamond | In motion |
  | Ring | Stopped or unknown |

- **A fine state is a dot and a word.** One that needs a look is a filled badge (`StatusBadge` decides). The sidebar shows no dot for what is fine.
- **Buttons are keys:** an edge at rest (`shadow-key`), one pixel down when pressed.
- **Tiles** (`AppTile`) are in page headers and in the sidebar's switch, never in lists.
- **Fonts:** IBM Plex Sans, and IBM Plex Mono for versions, commands and logs. Labels and table headers use the narrow width (`narrow`).
- **Sizes:** base 14 px, page titles 15, section titles and body 13, labels 12. Weight and grey show what matters, not size. Numbers use `tabular`.
- **Shape:** corners of 2 to 5 px. Everything in a card starts at `px-4`.
- **Motion** only when it says something. `prefers-reduced-motion` turns it off.
- **Not done here:** gradients, glass, glows, icons in coloured circles, grids of cards where a table says more, all-caps labels, decorative arrows, marketing words.

## Layout

The sidebar (`components/shell/sidebar.tsx`) holds all the navigation:

- **On the main pages:** those pages, then the projects and servers. A list stops at eight.
- **Inside a project, a server or the settings:** only the pages of that one. All of them are listed, none is behind a *More*. *Console* goes back, and the name at the top is a switch.
- **Always there:** search (`⌘K`), notifications, settings, account, and the padlock when `KEELSON_STEP_UP=on`.
- **On a phone:** a bar at the top, the current pages as tabs under it, the main pages at the bottom.

The scope comes from the address (`scopeOf` in `lib/nav-core.ts`). A page whose address does not name its project, such as a deployment, renders `<ScopeOwner project=…>`.

The console is edge to edge, in panes that scroll on their own (`data-console`). Other pages stop at 1440 px.

**On a wide screen** (`wide`, from 1800 px), a page says more instead of stretching: `WithAside` puts at its side what one asks next, such as the latest deployments, the open alarms or the live log (`components/kit/beside.tsx`). What is at the side always has a page of its own, since a narrower screen does not show it. Forms and settings have nothing at their side. A page that takes the whole width carries `data-wide`.

## Pages

- **Header** (`PageHeader`): title, state, one line of facts (`MetaItem`), actions on the right with one `primary`. Deeper pages show `crumbs`.
- **Body** (`PageBody`), made of `Section`s.
- **Lists are tables** (`Table`, `RowLink`). Less important columns go on a narrow screen. Cards are only for a few things to choose from.
- **Facts** use `Facts` or `FactRows`. Numbers that matter use `Stat` in a `STAT_GROUP`, with a `Sparkline`, `Bars` or `Meter`.
- **Tabs** (`TabLinks`) for the pages of one thing. Segmented controls (`components/ui/segments.ts`) for ranges and short choices.
- **Loading:** each page has a `loading.tsx` with the shape of what comes, and an `error.tsx` if it can fail.
- **A server that does not answer** is said where its data would be, never shown as an empty list.
- **Nothing to show:** an `EmptyState` that says why and what to do.
- **Updates** come by themselves with `<LiveRefresh servers slices>`. No polling.

## Actions

- One primary action per surface. Dangerous ones are `danger`, and say what they change first.
- Anything that changes a server uses `GatedButton`, which is off on a read-only server.
- What cannot be undone asks with `ConfirmDialog`. Destroying a named thing asks to type its name.
- `useOpAction` runs it and reports with a toast. `useOpenOutcome` opens what it started.
- Errors show in place, with `ActionError`.
- A control that cannot be used is disabled with its reason (`DisabledWithReason`), not hidden.

## Forms

- Every field is a `Field`, or a ready one: `TextField`, `TextAreaField`, `SelectField`, `SecretField`, `SwitchField`, `CheckboxField`.
- Choices are `Segmented`, or `ChoiceCards` when each needs a sentence.
- A form shows all its errors at once.
- Mark the minority: `optional` or `required`, whichever is rarer.
- Secrets are never shown back. A value shown once goes in a `CopyField` or a `CodeBlock`.

## Words

- Sentence case. Name the thing and the result: *Deploy v2.4.1 to production*, not *Submit*.
- Say what is wrong and what to do, in one line, where it shows.
- Times are relative, with the exact one on hover. Durations are short: `1m 12s`.
- The menu of a right click repeats what the page has, in fewer steps. It is never the only way to an action, it opens the same dialog as the button. Every page has it: a line is known by the link it holds, or by `data-thing` when it has none.
- Keys: `⌘K` opens the search, `g` then a letter goes to a page, `?` lists the rest. They do nothing in a field.

## Glossary and copy rules

One word per thing, in the dashboard, the docs, the errors and the API.

| Word | Meaning |
|---|---|
| **Project** | A product: its services, environments and routes. |
| **Service** | What a project runs: a container, files, a job or a database. |
| **Environment** | Where it runs: production, staging, a preview. |
| **Deployment** | One attempt to put a version in place. |
| **Route** | A domain, and where it goes. |
| **Connection** | A link to something outside, named `<type>/<name>`. |
| **Secret** | A value nobody can read back. |
| **Server** | A machine with an agent. |
| **Build machine** | A computer that only builds. |
| **Configuration** | The file of a project or a server. |
| **Settings** | Those of the dashboard, or how it reaches a server. |

Verbs:

- **Deploy**, **Roll back** (*rollback* is the noun), **Promote**.
- **Run now**, **Back up now**, **Restore**.
- **Add** inside something, **New** for a project, **Edit** for the rest.
- **Remove** what goes on running (a server). **Delete** data and files.

A server without a deploy secret is a **read-only server**. A failure always says what still serves.

## Accessibility

- Everything works with the keyboard, and the focus is always visible.
- An icon with a meaning has a label. The others are `aria-hidden`.
- Live regions announce changes of state only, politely.
- Text passes WCAG AA in both themes.
