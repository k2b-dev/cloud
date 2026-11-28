---
name: k2b-ui
description: >
  Build screens with @k2b/ui/v2, the primitives that own spacing, lines and
  type so an application writes no layout CSS. Use this skill whenever code
  imports from @k2b/ui/v2 or a task asks for a new or rebuilt screen in a
  Cloud application or another SolidJS app on @k2b/ui: workspaces, sidebars,
  heads, status rows, lists, tables, records, groups, forms, notices, mail-like
  readers. Covers which primitive to pick, the rules and why, recipes with
  code and picture, the messages of the checks with their fixes, and how to
  see what you built (describeV2 outline, layout measurement, screenshot).
---

# Build screens with @k2b/ui v2

v2 primitives own spacing, hairlines, heights and type. An application only
chooses **which** primitive stands **where** and fills it with data. There is
no `class`, `style`, `size` or `gap` to tune, and no app CSS outside `Canvas`.
That is the point: two agents building the same screen get the same result.

`@k2b/ui/v2` is **provisional** until the maintainer approves it. Names and
props may change in any release; check the types of the installed version.

## The look is part of done

Every screen follows [the look](references/look.md): a screen brief before
code, one hero with its real trend, the app's colour where it means
something, one data picture per row, a tinted head for the open object, a
large screen that uses its room; dense, not busy: each thing has its mark
(`Mark`, a person's `Avatar`), a state is a dot and its word, colour only
for problems, people stand beside what they did. Run its wireframe check on
your pictures: a screen that fails it is not done, however clean it is.

## Start here

1. Find the screen in the task table below and open its recipe in
   `recipes/` (code) and `images/` (picture at 1440 and 390 px). Read
   [recipes](references/recipes.md) for what each one shows. The same
   recipes stand live, with their states and generated props, on the topic
   pages of the UI section in Fibel (`/en/ui/v2/<topic>`; `read_doc`
   returns each as Markdown with the code).
2. Copy the recipe, keep its structure, replace the data. Change the
   arrangement only where the task really differs.
3. Check it, cheapest first (see "See what you built"). Fix every finding
   before you look at a picture.
4. Something has no primitive? Do not write CSS or a wrapper. Use the
   nearest primitive, write `// k2b-ui gap: <what is missing>` at that
   place, and name the gap in your report. The section "Not in v2 yet" of
   each topic page lists the gaps known now; it stays current.

Read [primitives](references/primitives.md) for every prop and place,
[mistakes](references/mistakes.md) when a check reports something, and
[seeing](references/seeing.md) for the feedback tools.

## Set up

```tsx
import { Workspace, Pane, Bar, List, Row } from "@k2b/ui/v2";
```

- Styles: `@k2b/ui/v2.css`. Every v2 class lives under the scope class
  `k2-ui` on an ancestor, never set by a screen.
- In a Cloud app, a page opts in with `ui: "v2"` on its layout; the layout
  puts `k2-ui` on the page's main area and loads v2.css with the app's accent
  tokens. Outside Cloud, the page template puts `class="k2-ui"` on `<body>`
  and loads `@k2b/ui/v2.css`.
- A screen is a component that returns one `Workspace`. It renders on the
  server; only the parts that need the browser are islands (`.island.tsx`):
  a button with its action, a field, a row's actions, a filter bar. An island
  stands wherever its primitive stands. v2.css and `describeV2` look through
  the `<solid-island>` and `<solid-client>` wrappers, so the layout stays the
  same. Never make the whole screen one island to keep its layout.
- The frame (`Workspace`, `Pane`, `Pane.Split`, `Nav`, heads, `Bar`) is server
  markup. One frame entry per page brings what it needs in the browser:
  `attachWorkspaces()` binds the drawer of the sidebar, its collapse
  (`collapsible`, Mod+Alt+S), the grips of its seams and tables and the folds
  of the `Nav`, and answers `Dialog.confirm` and `useToast`; the drawer, the
  alert dialog and the toaster load on their first use, a grip when the
  pointer or the focus reaches it. A `Table` with column widths stands inside
  the Workspace, or its column grips do nothing. A command of the page, such as "Hide navigation"
  in a search, calls `toggleWorkspaceSidebar()`: it does what the button and
  Mod+Alt+S do. A Cloud page with `ui: "v2"` has it. A standalone
  app renders one `.client.tsx` on the page:
  `export default () => { onMount(() => onCleanup(attachWorkspaces())); return null; }`.
- Keep islands small: a control, a row's actions, a list that updates. What
  takes a function (a `primary` or `Nav` entry with `onClick`, a group menu)
  works only inside an island; give it an `href` to keep it server markup.
- Strings come from the app's message catalog; recipes inline German sample
  text only to look like the real thing.
- A v2 island imports only from `@k2b/ui/v2`, including `useLocale` for the
  page's language: the `@k2b/ui` entry belongs to v1.

## What to use for what

| You want to show | Use | Recipe |
| --- | --- | --- |
| an app's frame: sidebar, head, columns | `Workspace` with `sidebar`, `head`, `primary` | all |
| the app's sections in the sidebar | `Nav` | `list-detail.tsx` |
| folders or pages in levels: in the sidebar; as rows (a folder's content) | a `Nav` group with `tree` (`load`, `loadMore` for what opens); `Table` with `rowKey` and `tree` | `tree.tsx` |
| the app's own rows in the sidebar (conversations), the phone's page | `Nav` `list` with `phone: "page"`, `search` and `primary` | `conversations.tsx` |
| views of the page, or areas of a record | `Tabs` (in the head `Bar`, or as `Pane` head) | `mail.tsx`, `record.tsx` |
| where a sub-page stands | `Path` in the head `Bar start` | – |
| the one main statement and key figures | `StatusRow` in `Pane status` | `table.tsx` |
| an exception in the statement ("1 ohne Zugriff") | `StatusRow marks` with a `Chip status` | – |
| many like things, one per line | `List` of `Row` | `mail.tsx` |
| a thing with a face (a base, a file, a table); an overview of such things with figures, people and a history; the first start of an app without data | `Mark` (`Row mark`, `Nav` item `color`, `Tiles color`); `Tiles variant="card"` (+ `create` for the new one); first start: `Pane center`, `Tiles perRow={4}` with `preview` and `onOpen` | `overview.tsx`, `start.tsx` |
| who did what; several people at once (a team, who has access) | `Digest activity`; `Avatar.Stack` | `overview.tsx`, `home.tsx` |
| a short history beside a number | `Spark`; in a cell `Cells.Cell trend` | `home.tsx` |
| many like things with columns | `Table` | `table.tsx` |
| a large table: select rows, groups, sticky first column | `Table` with `rowKey`, `select`, `group`, `sticky`; `StatusRow selection` | – |
| rows the person sorts by a column | a column's `sort` (`href` to the sorted page) and the table's `sort` (the column sorted now) | – |
| a list or table people filter, sort or group | `defineListQuery` (`@k2b/ui/v2/list-query`), then `FilterBar` in `Pane status` with `results` and `ListOrder` in its `end` (one row; a `StatusRow selection` takes its place while selecting) | `files.tsx`, `filtered-table.tsx` |
| files, photos, pages: a list, a grid, the open one | `Table` column `mark` (thumbnail), `Tiles variant="media"` with `select`, `Preview` in the detail, `Nav quota` | `files.tsx` |
| a settings page | `Cells` for the state, `Setting` rows (`was` for an unsaved change) | `settings-page.tsx` |
| filter values that load (people, customers) | a `lookup` field: `FilterBar` opens `Lookup`; in a form, `Lookup` itself | `filtered-table.tsx` |
| saved views of a list | `FilterBar views` with the app's `ViewStore`s (cookie, own table, none); leave it out and nothing is saved | – |
| a list beside the open entry | `Pane.Split` with a `Pane detail` | `list-detail.tsx` |
| a record (customer, contact) | `RecordHead` in the head, `Tabs`, `Pane side`; what its `kinds` say also stands in `Facts` (on the phone kinds give way to the name) | `record.tsx` |
| 2–4 key numbers side by side | `Cells` with `Cells.Cell` | `record.tsx` |
| a titled part of a page | `Section` (title, count, ≤ 2 actions, `more`) | `record.tsx` |
| what belongs together (a delivery, a thread) | `Group`; `folded` when done | `record-groups.tsx` |
| the way of a thing (arrived → … → paid) | `Steps` | `record-groups.tsx` |
| the newest few on a first page | `Digest` | `record.tsx` |
| labels with values | `Facts` (`inline` for one line) | `record.tsx` |
| something wrong, waiting, a person's note, an AI summary | `Notice` with `tone` (`bad`, `warn`, `note`, `ai`) | `list-detail.tsx` |
| one statement that stands out in a column (not a message) | `Band tone` with `Text` | – |
| something that needs this person | `Row yours` or `Chip yours` | `record-groups.tsx` |
| a form | `Field` / `Field.Row` with `Input`, `Select`, `DateInput`, `Check`, `Choice` | `form.tsx` |
| several short values (domains, addresses), an image, a one-time code | `TagsInput`, `ImageInput`, `CodeInput` in a `Field` | `settings.tsx` |
| a number on a range, a colour | `Slider`, `ColorInput` in a `Field` | `settings.tsx` |
| stars to rate something (a visit); a given rating shown | `Rating` in a `Field` (`required`, hint, error); `Rating readOnly` | – |
| a field that goes back to its default | `Field action` ("Auf Standard zurücksetzen") | `settings.tsx` |
| an answer that opens in place (a question in a FAQ) | `Disclosure` | `settings.tsx` |
| reading text, an email body, a page of Markdown | `Prose` | `content.tsx`, `mail.tsx` |
| attachments, media files, like things to press | `Tiles` | `content.tsx`, `mail.tsx` |
| a state, tag, amount, count | `Chip` | `table.tsx` |
| a person's or agent's picture | `Person image` on `Avatar`, `RecordHead avatar`, `Row avatar` (initials stay while it loads or fails) | – |
| a deed under way (saving, sending) | `Button busy`; a deed that cannot be taken now: `disabled` | `actions.tsx` |
| a toggle that is on or off (favourite, reply to all) | `Button pressed` (`true` on, `false` off) | `actions.tsx` |
| a token, key or ID to read and copy | `Facts` item with `mono` and `copy` | – |
| a free drawing (map, plan) | `Canvas` inside a primitive | `content.tsx`, `record.tsx` |
| a chart in a v2 screen | `Chart` from `@k2b/ui` (data types in `@k2b/ui/charts`) with `style={{ height: "100%" }}` in a `Canvas` with `height`, directly in its `Section`; no data: `Empty` in place of the `Canvas` | – |
| nothing to show (yet) | `Empty` where the data would stand; a table takes `empty` | `states.tsx`, `table.tsx` |
| data still loading | `Loading` where the list will stand; a table, `Facts` and `Cells.Cell` take `loading` | `states.tsx` |
| data that failed to load once | `Failed` with "Erneut versuchen", in place of the data only | `states.tsx` |
| a search in a head | `HeadSearch` with `label`, `value`, `onInput` (its symbol, "/" and its words come with it); with `end` for a filter | – |
| a search in a status row | `Input type="search"` with `icon`, `onKeyDown`, `ref`, `end` | – |
| a link that opens in place | `href` plus `onNavigate` on rows, tabs, nav entries, actions, buttons, chips | – |
| more deeds behind "…", or a choice of deeds behind a button | `Menu` with `items` (submenus, ticks, `danger`) | `actions.tsx` |
| the same deeds on a right-click or a long press on a row | `Menu.Context` around the `Row`, plus a `Menu` in its `end` | `actions.tsx` |
| a small panel behind a button (a preview, details) | `Popover` with `title` and `content` | `actions.tsx` |
| a short hint on a button | `Popover tip` around the `Button` | `actions.tsx` |
| "done" after a deed, with a way back | `useToast()`, then `toast(text, { undo })` | `dialogs.tsx` |
| a short task above the page (invite, save as a template) | `Dialog` with `title`, `foot`, `open`; a sheet on the phone | `dialogs.tsx` |
| a question before something that cannot be taken back | `await Dialog.confirm({ title, confirm })` | `dialogs.tsx` |

## The rules, and why

1. **One way per task.** Each need above has one primitive. A second way
   is how screens drift apart.
2. **Primitives own spacing, lines and type.** You never pick a gap, a
   padding or a font size. The checks fail the build otherwise.
3. **Fixed places, not free children.** Slots such as `head`, `status`,
   `sidebar`, `start`, `end`, `actions`, `marks` say where a thing goes. A
   plain `<div>` in a `Pane` is a finding.
4. **Variants only for meaning.** `tone`, `status`, `variant` say ok,
   waiting, wrong, AI, yours. Size comes from the place.
5. **Wrong fails at once.** Types reject a missing label; the rule and
   `describeV2` name the fix.
6. **Recipes for whole screens.** Copy one instead of composing from
   scratch.
7. **Rows and columns stay dense.** In a table with column `width`s, long
   text is cut with "…" and the row keeps its height; columns that matter
   less `drop` on the phone, and a table wider than a phone gets
   `phone(row)` (two-line rows). A small table without widths (a few rows
   in a group) wraps its cells instead; keep its texts short.
8. **Round is what you press; square is what structures.** Buttons, chips,
   inputs and tiles are round; panes, bands, sections, groups are square.
9. **Lines separate groups, not entries or the parts of one thing.** No
   line under a section head, none between its entries, none inside a
   `Group`. A list's head and its status row are one block: give the head
   to the list's `Pane` with its `status`, and the block draws one line.

One primary action per page: the filled `Button variant="primary"` in the
head, mirrored as `Workspace primary` so the phone shows it. A form page
without a head action has its "Save" as the one primary in its footer
`Bar`; a form shown beside a page that has a head primary saves with a
default (framed) button. An open dialog or sheet is a surface of its own
and has its own one primary (such as "Erstellen").

What a list has open belongs in the address: render the `Pane detail` only
while the address names an entry, give its `back` an `href` to the list
without that entry, and make rows open with `href` (plus `onNavigate` to
open in place). Reload, back and forward then show the same page.

"Erneut versuchen" belongs to one place only: `Failed`, standing where data
that failed to load once would stand. A connection that retries on its own
says so in the `StatusRow` without a button; something a person must fix is
a `Notice` that names the deed.

## Primitives in one line each

- **Frame:** `Workspace` (sidebar, head, primary), `Pane` (head, status,
  `width`, `detail`, `side`), `Pane.Split`, `Bar` (start, end), `Band`
  (`tone`), `Cells`, `Tiles`, `Canvas`. **Structure:** `Section`, `Group`,
  `Disclosure`.
- **Content:** `List`, `Row`, `Table`, `Facts`, `Text` (`type` meta, row,
  body, lead; `mono` for routes, paths and IDs), `Prose`, `Inline`, `Icon`, `Mark`, `Avatar`, `Avatar.Stack`,
  `Chip`, `Progress`, `Spark`, `Ticks`, `RangeBar`, `Heat`, `Steps`, `Preview`.
- **Controls:** `Button`, `Field`, `Field.Row`, `Setting`, `Input`,
  `Select`, `DateInput`, `DatePicker`, `Check`, `Choice`, `TagsInput`,
  `ImageInput`, `CodeInput`, `Slider`, `ColorInput`, `Rating`.
- **Components:** `Nav`, `Tabs`, `Path`, `StatusRow`, `Notice`, `Digest`,
  `RecordHead`, `FilterBar`, `ListOrder`, `Lookup`.
- **Overlays:** `Dialog`, `Dialog.confirm`, `Menu`, `Menu.Context`,
  `Popover` (panel or `tip`), `useToast`. **States:** `Empty`, `Loading`, `Failed`.
- **Tools:** `describeV2`, the tokens (`typeRoles`, `heights`, `textEdge`),
  and `@k2b/ui/v2/testing` for Playwright tests.

Not there yet (write a `k2b-ui gap` comment, never a replacement):
the mail and chat composer (comes from `@k2b/editor`), the menus of the
Markdown editor (the editor itself goes into a `Canvas`, where its toolbar
follows v2), a code block with highlighting, an image or video viewer, and an assistant
message or answer card.

Filters, sorts and groups have exactly one way: declare them once with
`defineListQuery`, show them with `FilterBar` and `ListOrder`; the app
filters on its server. The rules (one signal, no own parsing, no filter chips
by hand): [list queries](references/list-queries.md).

## See what you built

Cheapest first; stop at the first step that finds something, fix, repeat.

1. **Types** reject wrong props (a `Button` with only an icon and no
   `label`, a `Chip` with two kinds).
2. **The rule `v2-app-layout-css`** (`bun run check` in the Cloud monorepo)
   reports `class`, `style`, spreads and stylesheets outside `Canvas`.
3. **The outline** from `describeV2` lists every part with its text and
   count, and ends with `Problems` when something is off. About 30 lines,
   no picture.
4. **The layout measurement** (`measureV2Layout`) checks edges, double
   lines, type roles and grips at 1440 and 390 px.
5. **A screenshot** only when the outline leaves a doubt.

In the Cloud monorepo one command runs all five on a screen file:

```bash
bun packages/ui/scripts/v2-preview.ts path/to/screen.tsx --text   # 1-3, no browser
bun packages/ui/scripts/v2-preview.ts path/to/screen.tsx --png out # 1-5
```

Details, the outline format and use outside the monorepo:
[seeing](references/seeing.md).

## Most common mistakes

| Finding | Fix |
| --- | --- |
| `class on <div> in a v2 screen` | delete it; pick the primitive that owns that look |
| a segmented control (or a row of pressed buttons or chips) that switches views or panels | `Tabs`; a segmented control only chooses a value, such as a state or a width |
| own `URLSearchParams`, filter state beside the address, a row of filter `Chip`s or a filter `Popover` | declare the list with `defineListQuery`; show it with `FilterBar` and `ListOrder` (`filtered-table.tsx`) |
| `plain <div> in Pane` | put the content in `Band`, `Section`, `Group`, `List`, `Table` or `Notice` |
| `loose text in Pane` | wrap it in `<Text>` |
| `Button … stands alone in Pane` | move it into a `Bar end`, `Row action`, `Section actions` or `Notice actions` |
| `2 primary buttons` | keep one `primary`; the others are default or `ghost` |
| `primary action is hidden at this width` | add `Workspace primary` |
| `floating main action … covers …` | the form leaves on the phone: put it in a `Pane detail` or its own route |
| `Table … wider than its column` | give the table `phone(row)`; give a `Pane detail` beside it a `width` |
| `Group … stands in another Group` | flatten: one `Section`, several `Group`s |
| a line under a section head | remove your own divider; `Section` draws the one line |
| icon button without a name (type error) | give `label="…"` |

More, with before and after: [mistakes](references/mistakes.md).
