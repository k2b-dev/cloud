---
name: k2b-ui
description: >
  Build screens with @k2b/ui/v2: from an approved HTML mockup that is ported
  1:1, with the primitives carrying behaviour, or from primitives and
  recipes where no mockup is needed. Use this skill whenever code imports
  from @k2b/ui/v2 or a task asks for a new or rebuilt screen in a Cloud
  application or another SolidJS app on @k2b/ui: mockups, ports, workspaces,
  sidebars, heads, lists, tables, records, forms, notices, readers. Covers
  how a screen comes about, which primitive to pick, the rules and why,
  recipes with code and picture, and how to see what you built.
---

# Build screens with @k2b/ui v2

`@k2b/ui/v2` is **provisional** until the maintainer approves it. Names and
props may change in any release; check the types of the installed version.

## How a screen comes about

Our mockup becomes the product. A new or rebuilt screen is designed once,
as an HTML mockup, approved, and then ported without reinterpretation.
Details: [mockups](references/mockups.md). An agent for an app outside
Cloud starts with [the handoff](HANDOFF.md). Two phases: the **mockup**
(steps 1–2) needs only the package's `v2.css` and fonts and works with
every published version; the **port** (steps 3–6) needs `@k2b/ui` 0.67.0
(the few parts that come later: [the handoff](HANDOFF.md#newer-than-0670)).
Run `node <skill>/port/check.mjs` in the app before porting.

1. **Brief.** Write the screen brief: who uses it for what, the three most
   important things ranked, the hero, what 390, 1024, 1440 and 1920 px show
   ([the look](references/look.md#1-write-the-screen-brief)).
2. **Mockup.** Copy `mockup/starter.html`: plain HTML and CSS on the real
   v2 tokens and fonts, every state behind a `#hash`, blocks that will be
   primitives marked `data-v2="<Part>"`. Real, dense data inside the
   app's frame; `mockup/shoot.mjs` takes 390, 1024, 1440 and 1920 px after
   `document.fonts.ready`. Clear the 12/10 bar, then publish it for review.
3. **The approved mockup is the specification.** Port it 1:1: structure,
   density, values. Nothing is reinterpreted or "improved" on the way; a
   better idea goes back into the mockup first.
4. **Port.** The frame comes from primitives (`Workspace`, `Nav`, `Pane`,
   head `Bar`); the body is a `Canvas` with the mockup's markup in
   `<screen>.port.tsx` and its CSS in `<screen>.port.css` (tokens only,
   scoped, a header naming the mockup and version). Marked blocks become
   their primitive (`Button`, `Menu`, `Dialog`, fields, `Avatar`, `Mark`,
   `Chip`): behaviour, focus and accessibility come from
   there, never from the port.
5. **Done is a side-by-side:** mockup left, built right, same widths (390,
   1024, 1440), light, real frame, no visible difference. Without an
   approved mockup, no new or rebuilt screen goes ready.
6. **Lift what repeats.** After landing (never before), a block that
   repeats in the ports of three or more apps becomes a primitive or a
   default in `@k2b/ui/v2`; the ports move onto it with screenshots before
   and after that are equal or explained.

The main actions, one rule: **creating** is the `Nav primary`, an icon button beside the app's name; in a drawer/collapsed layout it stays in the head row; on the phone it floats while the list shows ([current frame gaps](references/look.md#11-the-phone-is-dense-too)).
For several kinds, give it a contextual `label` ("Neue Anfrage" in that view), no `items` chooser; change the kind inside the draft.
The **open object's** main deed is the one filled
button in its head (on the phone it floats instead while the detail is
open); `Workspace primary` carries what floats. A head that only says where
you are (a path, a search) is left out, even when a mockup draws it.

## The 12/10 bar

A mockup is shown only when every point holds; details, the self-review
and three gold references with what makes them 12/10: [gold](references/gold.md).

- a written brief; **one hero** from real data that answers the screen's question;
- **identity**: the app's colour where it means something, a sign for every thing;
- **density** of the gold references, at the numbers of the look;
- **SSR first**, then **every state** drawn: empty, later loading in its shape, failed, worst case;
- **rhythm, clean and flat**: clear and quiet 1 px lines, more air before a group (rule 9), no box in a box, colour only for state; **nothing moves**;
- **every width designed** (390 is not a squeezed desktop), real fonts.

Self-review: next to today's version, is it **visibly clearer**? If not,
it is an MVP and does not go out (clean but ordinary is a 9).

## Without a mockup

A small change to an existing screen (a field, a column, a state) needs no
mockup of its own: build it in the screen's way (in a port as markup in its
look, elsewhere from primitives). Anything else built without a mockup is a
**draft**: it can show an idea or serve as the base for the mockup, but a new
or rebuilt screen does not go ready from it. A draft starts from primitives:

1. Find the job in the table below, open its recipe in `recipes/` (code)
   and `images/`, and read [recipes](references/recipes.md). The recipe
   images show structure; where they differ from the look, the look wins.
   The same recipes stand live in Fibel (`/en/ui/v2/<topic>`; `read_doc`
   returns each as Markdown with the code).
2. Copy the recipe, keep its structure, replace the data.
3. Follow [the look](references/look.md): one hero with its real trend, the
   app's colour where it means something, a mark for every thing, a state as
   a dot and its word, colour only for problems, a tinted head for the open
   object. A screen that reads as default parts on an empty canvas is a
   wireframe, not done.
4. Check it, cheapest first ("See what you built").
5. No primitive for it? No CSS or wrapper: use the nearest primitive, write
   `// k2b-ui gap: <what is missing>` there, and name the gap in your report.

v2 primitives own spacing, hairlines, heights and type. A screen only
chooses **which** primitive stands **where** and fills it with data; there
is no `class`, `style`, `size` or `gap`, and no app CSS outside `Canvas`.
Two agents building the same screen get the same result. Every prop and
place: [primitives](references/primitives.md).

## Set up

- `import { Workspace, Pane, Bar, List, Row } from "@k2b/ui/v2";` and the
  styles `@k2b/ui/v2.css`, under the scope class `k2-ui` on an ancestor. In
  a Cloud app a page opts in with `ui: "v2"` on its layout; elsewhere the
  page template puts `class="k2-ui"` on `<body>`.
- A screen returns one server-rendered `Workspace`; the server fills every initial table, list and record: no client-side first load or first-paint skeleton.
- Only browser interactions are islands (`.island.tsx`); `attachWorkspaces()` wakes the server frame. Later loads that replace a result use its exact shape; quiet refetches keep content, load-more appends placeholders, empty stays empty ([loading](references/look.md#loading-without-real-content)).
- Strings come from the app's message catalog. A v2 island imports only from
  `@k2b/ui/v2`, also `useLocale`.

## What to use for what

| You want to show | Use | Recipe |
| --- | --- | --- |
| an app's frame: sidebar, head, columns | `Workspace` with `sidebar`, `head`, `primary` | all |
| the app's sections in the sidebar | `Nav`; fold rare entries with `items`, unique names; one short entry `hint`; no group description, `action` icon + tooltip only ([long nav](references/look.md#long-navigation)) | `list-detail.tsx` |
| folders or pages in levels: in the sidebar; as rows (a folder's content); a choice in levels (a category) | a `Nav` group with `tree` (`load`, `loadMore` for what opens); `Table` with `rowKey` and `tree`; `List` with `selection` (`createCollectionSelection`), `onExpandedChange` and `Row value`, `level`, `expanded`, no controls in its rows | `tree.tsx`, `list-keys.tsx` |
| conversations in the sidebar and a chat thread (bubbles, events, day divider, internal note, anchored history, composer slot) | `Nav list phone="page"`; `Canvas` drawing with `Avatar`, `Text`, `Notice`, `Input` (thread/bubble/composer gaps) | `conversations.tsx` |
| views of the page, or areas of a record | `Tabs` in the head `Bar` or `Pane head`; link tabs go in `links` (after the views, behind one quiet line) with `href` + `endIcon` (normally `arrow-up-right`, choose another if that means something else); see [primitives](references/primitives.md) | `mail.tsx`, `record.tsx` |
| where a sub-page stands | `Path` in the head `Bar start` | – |
| the one main statement and key figures | `StatusRow` in `Pane status` | `table.tsx` |
| an exception in the statement ("1 ohne Zugriff") | `StatusRow marks` with a `Chip status` | – |
| many like things, one per line; a row selected for pairing | `List` of `Row`; a list without a bound: `VirtualList` with `paging` (next release); pairing uses `Row select={{ selected, mode: "tint" }}`: whole-row blue tint, the same quiet divider as every row, no checkbox or border; distinct from `current` (open) and `tick` (done) | `mail.tsx` |
| a thing with a face (a base, a file, a table); an overview of such things with figures, people and a history; the first start of an app without data | `Mark` (`Row mark`, `Nav` item `color`, `Tiles color`); `Tiles variant="card"` (+ `create` for the new one); first start: `Pane center`, `Tiles perRow={4}` with `preview` and `onOpen`; tiles the person arranges (a start page's widgets): `Board` | `overview.tsx`, `start.tsx` |
| who did what; several people at once (a team, who has access) | `Digest activity`; `Avatar.Stack` | `overview.tsx`, `home.tsx` |
| a short history beside a number | `Spark`; in a cell `Cells.Cell trend` | `home.tsx` |
| many like things with columns; a row that unfolds in place (an article's stock per warehouse); a short table whose columns explain themselves (an order's positions) | `Table`; rows without a bound: `virtual` and `paging` (next release); unfolding: `expand` with a `rowKey` (next release); no visible column heads: `head={false}` (nothing sorts, sizes or selects all rows then) | `table.tsx`, `table-expand.tsx`, `table-without-head.tsx` |
| a large table: select rows, groups, sticky first column | `Table` with `rowKey`, `select`, `group`, `sticky`; `SelectionBar` | – |
| rows the person sorts by a column | a column's `sort` (`href` to the sorted page) and the table's `sort` (the column sorted now) | – |
| a list or table people filter, sort or group; files, photos, pages as a list, a grid and the open one | `defineListQuery` (`@k2b/ui/v2/list-query`), then `FilterBar` in `Pane status` with `results` and `ListOrder` in its `end` (one row; a `StatusRow selection` takes its place while selecting); for files `Table` column `mark` (thumbnail), `Tiles variant="media"` with `select`, `Preview` in the detail, `Nav quota={<NavQuota … />}` | `files.tsx`, `filtered-table.tsx` |
| filter values that load (people, customers) | a `lookup` field: `FilterBar` opens `Lookup`; in a form, `Lookup` itself | `filtered-table.tsx` |
| saved views of a list | `FilterBar views` with the app's `ViewStore`s (cookie, own table, none); leave it out and nothing is saved | – |
| a list beside the open entry | `Pane.Split` with a `Pane detail` | `list-detail.tsx` |
| a record (customer, contact); one whose tall head scrolls away and leaves its line (on the phone it goes whole, its deeds at the way back) | `RecordHead` in the head, `Tabs`, `Pane side`; what its `kinds` say also stands in `Facts` (on the phone kinds give way to the name); `Pane headScrolls` with `RecordHead` as its `head`; over a table that scrolls itself (`Table virtual` or `sticky`) the head gives way to the rows down to its 60 px line on its own, no prop (on the phone it scrolls away with the rows); paging through the list it came from: `RecordHead pager` | `record.tsx`, `record-scroll.tsx` (state `paged`) |
| a thing's record with a quiet line (a run) | `RecordHead mark meta`: the mark, the name, a quiet line under it ("Job · Mail · mail:import") in the head's 56 px; the line gives way on the phone | – |
| 2–4 key numbers side by side | `Cells` with `Cells.Cell` | `record.tsx` |
| a titled part of a page | `Section` (title, count, ≤ 2 actions, `more`) | `record.tsx` |
| what belongs together (a delivery, a thread) | `Group`; `folded` when done | `record-groups.tsx` |
| the way of a thing (arrived → … → paid); done in part, ended with its reason, a step’s document as a link | `Steps` (`partial`, `ended`, `href`) | `record-groups.tsx` (state `ways`) |
| the newest few on a first page | `Digest` | `record.tsx` |
| labels with values | `Facts` (`inline` for one line) | `record.tsx` |
| something wrong, waiting, a person's note, an internal note, an AI summary | `Notice` with `tone` (`bad`, `warn`, `note`, `neutral`, `ai`) | `list-detail.tsx` |
| one statement that stands out in a column (not a message) | `Band tone` with `Text` | – |
| something that needs this person | `Row yours` or `Chip yours` | `record-groups.tsx` |
| a form; a free text with suggestions while typing (a maker, a brand); a short form in a dialog, its labels beside the controls | `Field` / `Field.Row` with `Input`, `Select`, `DateInput`, `TimeInput`, `DateTimeInput`, `Check`, `Choice`; suggestions: `Combobox`, the app loads them; `Field.Beside` around a dialog's `Field`s | `form.tsx` (state `maker` for `Combobox`), `dialog-form.tsx` |
| an editor for rows of several fields (positions, bank accounts) | `RowBox`: one box per row, states on its cells, `Input` and `Select` in them; one value per row: a `Field` per value | `row-box.tsx` |
| several short values (domains, addresses), an image, a one-time code; code or a query, drawn by the app, with suggestions | `TagsInput`, `ImageInput`, `CodeInput` in a `Field`; `CodeField` (`line` with `CodeField.Token`, `popup` of `CodeField.Option`s) | `settings.tsx`, `code-field.tsx` |
| a number on a range, a colour | `Slider`, `ColorInput` in a `Field` | `settings.tsx` |
| stars to rate something (a visit); a given rating shown | `Rating` in a `Field` (`required`, hint, error); `Rating readOnly` | – |
| a settings page; a field that goes back to its default | `Cells` for the state over `Setting` rows (`was` for an unsaved change); `Field action` or `Setting action` ("Auf Standard zurücksetzen") | `settings-page.tsx`, `settings.tsx` |
| an answer that opens in place (a question in a FAQ) | `Disclosure` | `settings.tsx` |
| reading text, an email body, a page of Markdown | `Prose` | `content.tsx`, `mail.tsx` |
| attachments, media files, like things to press | `Tiles` | `content.tsx`, `mail.tsx` |
| a state, tag or count; one amount in a head or headline | `Chip`; table amounts default to plain right-aligned tabular numbers. Approved money-direction language may use row-weight `Chip amount` in rows, `--k2-amount-in`/`-out` and out `variant="mark"` ([look rule 4](references/look.md#4-rows-keep-one-height)) | `table.tsx` |
| a banner across the top of a page or detail (a place's picture); `slim` above a task | `Cover` directly in the `Pane` (no `src`: no band) | – |
| a person's or agent's picture | `Person image` on `Avatar`, `RecordHead avatar`, `Row avatar` (initials stay while it loads or fails) | – |
| a deed under way (saving, sending) | `Button busy`, `busy` on an `Action` (next release); a deed that cannot be taken now: `disabled`, with `reason` saying why | `actions.tsx` |
| a toggle that is on or off (favourite, reply to all) | `Button pressed` (`true` on, `false` off) | `actions.tsx` |
| a token, key or ID to read and copy; a command or code to copy (a terminal's output) | `Facts` item with `mono` and `copy`; `Code` (`terminal`) | – |
| a free drawing (map, plan) | `Canvas` inside a primitive | `content.tsx`, `record.tsx` |
| a chart in a v2 screen | `Chart` from `@k2b/ui` (data types in `@k2b/ui/charts`) with `style={{ height: "100%" }}` in a `Canvas` with `height`, directly in its `Section`; loading, failed or no data: `Loading`, `Failed` or `Empty` inside it | – |
| nothing to show (yet) | `Empty` holds the sentence and one way out; the hero only the number + one short word; a table takes `empty`. A main page's whole place empty, failed or at first start: `Empty`/`Failed` with `illustration={<Illustration name="…" />}` and `title`, one motif of the set, never in a dense list, toolbar or dialog ([rule](references/primitives.md#states)). A detail column with nothing open: `Workspace detail` draws "Nichts ausgewählt" by itself, no `detailEmpty` text or icon. Nothing to do (open work cleared): `Done`, a check without words; after a deed go straight to the next entry, never a screen between | `states.tsx` (state `done`), `table.tsx`, `illustrated-states.tsx`, `list-detail.tsx` |
| server data: load, change, still loading | `query.create` / `query.createInfinite` from the server's `initial` (`enabled` for an interaction), `mutation.create` bound to `Button mutation` ([data](references/data.md)); a later load that replaces the result: `Loading rows lines`, `Table loading`, `Facts loading`, `Cells.Cell loading`; exact result geometry and reserved bands; quiet refetch, load-more and empty rules: [loading](references/look.md#loading-without-real-content) | `mockup/starter.html` |
| data that never loaded; a failed refresh or "load more" beside content that stays | `Failed` holds the sentence + retry; the hero only the number or "–" + one short word. Beside kept content a `Notice tone="bad"` with a retry, mounted through the retry ([failed loads](references/data.md#failed-loads)) | `states.tsx` |
| a search in a head | `HeadSearch` with `label`, `value`, `onInput` (its symbol, "/" and its words come with it); with `end` for a filter | – |
| a search in a status row | `Input type="search"` with `icon`, `onKeyDown`, `ref`, `end` | – |
| a link that opens in place | `href` plus `onNavigate` on rows, tabs, nav entries, actions, buttons, chips | – |
| more deeds behind "…", or a choice of deeds behind a button; a shortcut (⌘ K, Strg + K) | `Menu` with `items` (submenus, ticks, `danger`, one `accent` entry in a palette colour, `keys: menuKeys("mod+d")`); a column's keys ("↑ ↓ Wählen") `StatusRow shortcuts` (not on touch); elsewhere `Kbd keys="mod+k"`; the page's head runs `keyboardPlatformScript` (Cloud does) so a Mac shows ⌘ from the first paint | `actions.tsx`, `list-keys.tsx` |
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
6. **Link once per screen.** References use quiet underlined `Text href`; overview numbers lead to their target with quiet “›”. States keep their dot, word and tone; their tile/head links. No “›” to content already here, no inner link in a linked row ([rules and API gaps](references/look.md#content-links)). Copy whole-screen recipes.
7. **Rows share one baseline and at most two type styles** (font, size,
   weight). An accent is colour OR weight, never both; codes use the row
   font, numbers in a column tabular, units the same size, only quiet; icons centre on
   the text. Names: free width first, then `drop` a secondary column, then wrap between words: two lines are the aim, a longer name wraps and is never cut.
   `drop` is phone-only; the screen chooses columns for data-dependent hiding. Wide tables get `phone(row)` ([row type and wrap](references/look.md#4-rows-keep-one-height)).
8. **Round is what you press; square is what structures.** Buttons, chips,
   inputs and tiles are round; panes, bands, sections, groups are square.
   **Calm surfaces:** no grey bands behind heads, hints or stage counts; a
   state's colour sits on its sign, not its words; secondary keys stay on
   the name's line; value choices are a `SegmentedControl`
   ([calm surfaces](references/look.md#13-calm-surfaces-light-lines-no-grey-bands)).
9. **Lines and air give the rhythm, in two steps.** The clear line
   (`--k2-line`) parts regions, sections and groups; the quiet line
   (`--k2-line-subtle`) parts rows; nothing inside one thing (under a section
   head, inside a group). Measure text bottom to next text top: before a group head ≥ 1.5 × the row-to-row gap,
   after it ≤ 0.75 × (8 px-padded `Row`s and centred 44 px table rows alike; [examples](references/look.md#6-two-line-weights)).
   List group heads stay 43 px high (the normal one-line `ListGroup` box), a small table and its phone form draw theirs the same way, the large table and a virtual one keep a 36 px group row on the surface or a fixed head; only quiet text-link actions, no button or hint inside.
   Detail sub-heads: 16 px above, 4 below. Hero padding is the primitive's (`Band` 12/12, `Figures` 16/16), as are the [section sizes](references/look.md#9-dense-not-busy). A list's head and its status row are one block with one line under it; a toolbar in a row of its own under a head draws no line (only tabs keep theirs). No head row of actions alone: they go in the pane's `head` beside its `status`, ending the title row ("5 Buckets … +"); a FilterBar with nothing set ends it too, before that action (`measureV2Layout` reports both). Tabs stand on their line: a tab's words 9 px over its mark in every bar of tabs, name and count on one baseline, and all else in their row (name, deeds, toolbar) on theirs. A FilterBar in a row of its own has as much room above its first control as at its start (the edge); one that is its list's status row keeps 52 px ([details](references/look.md#6-two-line-weights)).

One primary action per page: the filled `Button variant="primary"` in the head, mirrored as `Workspace primary` so the
phone shows it. An assistant's deed is `Button variant="ai"`, filled plum, no primary: it may stand beside it. The plum says it is the assistant, so its words are the verb alone ("Untersuchen", never "Mit Gustav klären"). Settings that change stored values save with
`UnsavedBar` (a `createDraft`; it shows only while something changed). A form that makes something new has "Save" as
the one primary in its pane's `foot`: a bar at its end, and with `footFixed` fixed at the bottom on the phone, where
`Workspace primary` then does not float. An open dialog or sheet has its own one primary path: alternatives that change the form use `Choice` at the top; others a quiet footer `Menu`. Never tabs inside a dialog ([details](references/primitives.md#overlays-dialog-menu-popover-toast)). Floating bars are the primary blue, with the same room from their edge to their controls above, below and at both ends; no group at an end adds its own ([details](references/primitives.md#overlays-dialog-menu-popover-toast)).

What a list has open belongs in the address: render the `Pane detail` only
while the address names an entry, give its `back` an `href` to the list
without that entry, and make rows open with `href` (plus `onNavigate` to
open in place). Reload, back and forward then show the same page.

"Erneut versuchen" for a load: `Failed` in place of data that never loaded, a
`Notice` strip beside content that stays. A connection that retries on its own
says so in the `StatusRow` without a button; something a person must fix is a
`Notice` that names the deed.

Not there yet (write a `k2b-ui gap` comment, never a replacement):
a chat composer (a letter has `Composer` of `@k2b/editor/composer`), the menus
of the Markdown editor (`@k2b/editor` itself goes into a `Canvas`, where its
toolbar follows v2), a code block with highlighting, an image or video viewer, and an assistant
message or answer card.

Filters, sorts and groups have exactly one way: declare them once with
`defineListQuery`, show them with `FilterBar` and `ListOrder`; the app
filters on its server. The rules (one signal, no own parsing, no filter chips
by hand): [list queries](references/list-queries.md).

## See what you built

Cheapest first; stop at the first step that finds something, fix, repeat.

1. **Types** reject wrong props (a `Button` with only an icon and no
   `label`, a `Chip` with two kinds).
2. **The layout rule:** no `class`, `style`, spread or stylesheet outside
   `Canvas` (Cloud's repository checks it; elsewhere review the diff).
3. **The outline** from `describeV2` lists every part with its text and
   count, and ends with `Problems` when something is off. About 30 lines,
   no picture.
4. **The layout measurement** (`measureV2Layout`) checks edges, double
   lines, type roles, grips and off-pixel boxes at 1440 and 390 px.
5. **A screenshot** only when the outline leaves a doubt. A ported screen
   ends with its side-by-side against the mockup at 390, 1024 and 1440 px;
   the measurement skips the inside of a `Canvas`, so axe and the
   side-by-side judge the port.

In the app's Playwright tests, `describeV2Page` and `measureV2Layout` from
`@k2b/ui/v2/testing` run steps 3 and 4: [seeing](references/seeing.md). A
check names a finding; [mistakes](references/mistakes.md) gives its fix.
