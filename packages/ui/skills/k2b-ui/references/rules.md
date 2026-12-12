# Rules and the choice of parts

v2 primitives own spacing, hairlines, heights and type. A screen only
chooses **which** primitive stands **where** and fills it with data; there
is no `class`, `style`, `size` or `gap`, and no app CSS outside `Canvas`.
Two agents building the same screen get the same result. Every prop and
place: [primitives](primitives.md).

## What to use for what

The recipes are in `recipes/`; [recipes](recipes.md) describes each.

| You want to show | Use | Recipe |
| --- | --- | --- |
| an app's frame: sidebar, head, columns | `Workspace` with `sidebar`, `head`, `primary` | all |
| the app's sections in the sidebar | `Nav`; fold rare entries with `items`, unique names; one short entry `hint`; no group description, `action` icon + tooltip only ([long nav](look.md#long-navigation)) | `list-detail.tsx` |
| folders or pages in levels: in the sidebar; as rows (a folder's content); a choice in levels (a category) | a `Nav` group with `tree` (`load`, `loadMore` for what opens); `Table` with `rowKey` and `tree`; `List` with `selection` (`createCollectionSelection`), `onExpandedChange` and `Row value`, `level`, `expanded`, no controls in its rows | `tree.tsx`, `list-keys.tsx` |
| conversations in the sidebar and a chat thread (bubbles, events, day divider, internal note, anchored history, composer slot) | `Nav list phone="page"`; `Canvas` drawing with `Avatar`, `Text`, `Notice`, `Input` (thread/bubble/composer gaps) | `conversations.tsx` |
| views of the page, or areas of a record | `Tabs` in the head `Bar` or `Pane head`; link tabs go in `links` (after the views, behind one quiet line) with `href` + `endIcon` (normally `arrow-up-right`, choose another if that means something else); see [primitives](primitives.md) | `mail.tsx`, `record.tsx` |
| where a sub-page stands | `Path` in the head `Bar start` | – |
| the one main statement and key figures | `StatusRow` in `Pane status` | `table.tsx` |
| an exception in the statement ("1 ohne Zugriff") | `StatusRow marks` with a `Chip status` | – |
| many like things, one per line; a row selected for pairing | `List` of `Row`; a list without a bound: `VirtualList` with `paging`; pairing uses `Row select={{ selected, mode: "tint" }}`: whole-row blue tint, the same quiet divider as every row, no checkbox or border; distinct from `current` (open) and `tick` (done) | `mail.tsx` |
| a thing with a face (a base, a file, a table); an overview of such things with figures, people and a history; the first start of an app without data | `Mark` (`Row mark`, the `color` of a `Nav` item or of a tile); `Tiles variant="card"` (+ `create` for the new one); first start: `Pane center`, `Tiles perRow={4}` with `preview` and `onOpen`; tiles the person arranges (a start page's widgets): `Board` | `overview.tsx`, `start.tsx` |
| who did what; several people at once (a team, who has access) | `Digest activity`; `Avatar.Stack` | `overview.tsx`, `home.tsx` |
| a short history beside a number | `Spark`; in a cell `Cells.Cell trend` | `home.tsx` |
| many like things with columns; a row that unfolds in place (an article's stock per warehouse); a short table whose columns explain themselves (an order's positions) | `Table`; rows without a bound: `virtual` and `paging`; unfolding: `expand` with a `rowKey`; no visible column heads: `head={false}` (nothing sorts, sizes or selects all rows then) | `table.tsx`, `table-expand.tsx`, `table-without-head.tsx` |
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
| attachments, media files, like things to press; the large view of a picture, video or PDF | `Tiles`; `Lightbox` (`renderers={null}` on a page with `v2.css` alone) | `content.tsx`, `mail.tsx` |
| a state, tag or count; one amount in a head or headline | `Chip`; table amounts default to plain right-aligned tabular numbers. Approved money-direction language may use row-weight `Chip amount` in rows, `--k2-amount-in`/`-out` and out `variant="mark"` ([look rule 4](look.md#4-rows-keep-one-height)) | `table.tsx` |
| a banner across the top of a page or detail (a place's picture); `slim` above a task | `Cover` directly in the `Pane` (no `src`: no band) | – |
| a person's or agent's picture | `Person image` on `Avatar`, `RecordHead avatar`, `Row avatar` (initials stay while it loads or fails) | – |
| a deed under way (saving, sending) | `Button busy`, `busy` on an `Action`; a deed that cannot be taken now: `disabled`, with `reason` saying why | `actions.tsx` |
| a toggle that is on or off (favourite, reply to all) | `Button pressed` (`true` on, `false` off) | `actions.tsx` |
| a token, key or ID to read and copy; a command or code to copy (a terminal's output) | `Facts` item with `mono` and `copy`; `Code` (`terminal`) | – |
| a free drawing (map, plan) | `Canvas` inside a primitive | `content.tsx`, `record.tsx` |
| a chart in a v2 screen | `Chart` from `@k2b/ui` (data types in `@k2b/ui/charts`) with `style={{ height: "100%" }}` in a `Canvas` with `height`, directly in its `Section`; loading, failed or no data: `Loading`, `Failed` or `Empty` inside it | – |
| nothing to show (yet) | `Empty` holds the sentence and one way out; the hero only the number + one short word; a table takes `empty`. A main page's whole place empty, failed or at first start: `Empty`/`Failed` with `illustration={<Illustration name="…" />}` and `title`, one motif of the set, never in a dense list, toolbar or dialog ([rule](primitives.md#states)). A detail column with nothing open: `Workspace detail` draws "Nichts ausgewählt" by itself, no `detailEmpty` text or icon. Nothing to do (open work cleared): `Done`, a check without words; after a deed go straight to the next entry, never a screen between | `states.tsx` (state `done`), `table.tsx`, `illustrated-states.tsx`, `list-detail.tsx` |
| server data: a change, a later load | a mutation bound to `Button mutation` ([data](data.md)); a later load that replaces the result: `Loading rows lines`, `Table loading`, `Facts loading`, `Cells.Cell loading`; exact result geometry and reserved bands; quiet refetch, load-more and empty rules: [loading](look.md#loading-without-real-content) | `mockup/starter.html` |
| data that never loaded; a failed refresh beside content that stays | `Failed` holds the sentence + retry; the hero only the number or "–" + one short word. Beside kept content a `Notice tone="bad"` with a retry, mounted through the retry; a failed next page under `paging` reports itself ([failed loads](data.md#failed-loads)) | `states.tsx` |
| a search in a head | `HeadSearch` with `label`, `value`, `onInput` (its symbol, "/" and its words come with it); with `end` for a filter | – |
| a search in a status row | `Input type="search"` with `icon`, `onKeyDown`, `ref`, `end` | – |
| a link that opens in place | `href` plus `onNavigate` on rows, tabs, nav entries, actions, buttons, chips | – |
| more deeds behind "…", or a choice of deeds behind a button; a shortcut (⌘ K, Strg + K) | `Menu` with `items` (submenus, ticks, `danger`, one `accent` entry in a palette colour, `keys: menuKeys("mod+d")`); a column's keys ("↑ ↓ Wählen") `StatusRow shortcuts` (not on touch); elsewhere `Kbd keys="mod+k"`; the page's head runs `keyboardPlatformScript` so a Mac shows ⌘ from the first paint | `actions.tsx`, `list-keys.tsx` |
| the same deeds on a right-click or a long press on a row | `Menu.Context` around the `Row`, plus a `Menu` in its `end` | `actions.tsx` |
| a small panel behind a button (a preview, details) | `Popover` with `title` and `content` | `actions.tsx` |
| a short hint on a button | `Popover tip` around the `Button` | `actions.tsx` |
| "done" after a deed, with a way back | `useToast()`, then `toast(text, { undo })` | `dialogs.tsx` |
| a short task above the page (invite, save as a template) | `Dialog` with `title`, `foot`, `open`; a sheet on the phone | `dialogs.tsx` |
| a question before something that cannot be taken back | `await Dialog.confirm({ title, confirm })` | `dialogs.tsx` |

## The main actions

One rule: **creating** is the `Nav primary`, an icon button beside the app's name; in a drawer/collapsed layout it stays in the head row; on the phone it floats while the list shows ([current frame gaps](look.md#11-the-phone-is-dense-too)).
For several kinds, give it a contextual `label` ("Neue Anfrage" in that view), no `items` chooser; change the kind inside the draft.
The **open object's** main deed is the one filled
button in its head (on the phone it floats instead while the detail is
open); `Workspace primary` carries what floats. A head that only says where
you are (a path, a search) is left out, even when a mockup draws it.

## The rules, and why

1. **One way per task.** Each need above has one primitive. A second way
   is how screens drift apart.
2. **Primitives own spacing, lines and type.** You never pick a gap, a
   padding or a font size. The repository checks of Cloud fail the build otherwise.
3. **Fixed places, not free children.** Slots such as `head`, `status`,
   `sidebar`, `start`, `end`, `actions`, `marks` say where a thing goes. A
   plain `<div>` in a `Pane` is a finding.
4. **Variants only for meaning.** `tone`, `status`, `variant` say ok,
   waiting, wrong, AI, yours. Size comes from the place.
5. **Wrong fails at once.** Types reject a missing label; the rule and
   `describeV2` name the fix.
6. **Link once per screen.** References use quiet underlined `Text href`; overview numbers lead to their target with quiet “›”. States keep their dot, word and tone; their tile/head links. No “›” to content already here, no inner link in a linked row ([rules and API gaps](look.md#content-links)). Copy whole-screen recipes.
7. **Rows share one baseline and at most two type styles** (font, size,
   weight). An accent is colour OR weight, never both; codes use the row
   font, numbers in a column tabular, units the same size, only quiet; icons centre on
   the text. Names: free width first, then `drop` a secondary column, then wrap between words: two lines are the aim, a longer name wraps and is never cut.
   `drop` is phone-only; the screen chooses columns for data-dependent hiding. Wide tables get `phone(row)` ([row type and wrap](look.md#4-rows-keep-one-height)).
8. **Round is what you press; square is what structures.** Buttons, chips,
   inputs and tiles are round; panes, bands, sections, groups are square.
9. **Lines and air give the rhythm, in two steps.** The clear line
   (`--k2-line`) parts regions, sections and groups; the quiet line
   (`--k2-line-subtle`) parts rows; nothing inside one thing (under a section
   head, inside a group). Measure text bottom to next text top: before a group head ≥ 1.5 × the row-to-row gap,
   after it ≤ 0.75 × (8 px-padded `Row`s and centred 44 px table rows alike; [examples](look.md#6-two-line-weights)).
   List group heads stay 43 px high (the normal one-line `ListGroup` box), a small table and its phone form draw theirs the same way, the large table and a virtual one keep a tinted or fixed 36 px head; only quiet text-link actions, no button or hint inside.
   Detail sub-heads: 16 px above, 4 below. Hero padding is the primitive's (`Band` 12/12, `Figures` 16/16), as are the [section sizes](look.md#9-dense-not-busy). A list's head and its status row are one block with one line under it; a toolbar in a row of its own under a head draws no line (only tabs keep theirs). No head row of actions alone: they go in the pane's `head` beside its `status`, ending the title row ("5 Buckets … +"); a FilterBar with nothing set ends it too, before that action (`measureV2Layout` reports both). Tabs stand on their line: a tab's words 9 px over its mark in every bar of tabs, name and count on one baseline, and all else in their row (name, deeds, toolbar) on theirs. A FilterBar in a row of its own has as much room above its first control as at its start (the edge); one that is its list's status row keeps 52 px ([details](look.md#6-two-line-weights)).

One primary action per page: the filled `Button variant="primary"` in the head, mirrored as `Workspace primary` so the
phone shows it. An assistant's deed is `Button variant="ai"`, filled plum, no primary: it may stand beside it. The plum says it is the assistant, so its words are the verb alone ("Untersuchen"), never the assistant's name. Settings that change stored values save with
`UnsavedBar` (a `createDraft`; it shows only while something changed). A form that makes something new has "Save" as
the one primary in its pane's `foot`: a bar at its end, and with `footFixed` fixed at the bottom on the phone, where
`Workspace primary` then does not float. An open dialog or sheet has its own one primary path: alternatives that change the form use `Choice` at the top; others a quiet footer `Menu`. Never tabs inside a dialog ([details](primitives.md#overlays-dialog-menu-popover-toast)). Floating bars are the primary blue, with the same room from their edge to their controls above, below and at both ends; no group at an end adds its own ([details](primitives.md#overlays-dialog-menu-popover-toast)).

What a list has open belongs in the address: render the `Pane detail` only
while the address names an entry, give its `back` an `href` to the list
without that entry, and make rows open with `href` (plus `onNavigate` to
open in place). Reload, back and forward then show the same page.

A retry for a load: `Failed` in place of data that never loaded, a `Notice`
strip beside content that stays, and the list's own `Failed` row for a next
page under `paging`. A connection that retries on its own
says so in the `StatusRow` without a button; something a person must fix is a
`Notice` that names the deed.

Not there yet (write a `k2b-ui gap` comment, never a replacement):
a chat composer (a letter has `Composer` of `@k2b/editor/composer`), the menus
of the Markdown editor (`@k2b/editor` itself goes into a `Canvas`, where its
toolbar follows v2), a code block with highlighting, and an assistant message or answer card.

Filters, sorts and groups have exactly one way: declare them once with
`defineListQuery`, show them with `FilterBar` and `ListOrder`; the app
filters on its server. The rules (one signal, no own parsing, no filter chips
by hand): [list queries](list-queries.md).
