# Rules and the choice of parts

## Before building a screen

Start with the person's task. Rank the information they need. Check the
paths people already use. Keep controls where people look for them and
redirect old addresses. Do not add a hint that something moved.
Follow [the approval process](mockups.md#from-brief-to-approved-screen).

**Frame and actions**

- Give each region one purpose. Use one navigation for independent destinations,
  tabs for views, filters for restrictions and actions for operations.
  The only number in navigation is the [count of a list](#numbers-above-a-list).
  Let the active entry establish location.
  Show a path only when the hierarchy matters. Add a head only for identity,
  facts, views or useful controls. Omit a head just for location, search or New.
- Prefer few pages that do their job. Leave out an overview when the switcher
  in the navigation already leads to every item. Open the last used item instead.
- A head never holds only an action. Put it at the end of the [title line](primitives.md#section).
- Never [count the entries of a list above it](#numbers-above-a-list).
  Show the [exception on its row](recipes.md#frametsx-the-frame-of-an-app).
- Never name a [group](primitives.md#group) like its only row.
- Draw no line under a toolbar or between things that [belong together](look.md#6-two-line-weights).
- Keep [corners concentric](primitives.md#overlays-dialog-menu-popover-toast). Add the inset to the inner radius.
- Run a [notice](primitives.md#notice) from edge to edge without a frame.
- Let labels and values explain the work. Cut introductions, repeated headings
  and instructions for obvious controls. Keep consequences, limits and recovery.
- Cut sentences that only reassure or explain the obvious. See [screen wording](look.md#screen-wording).
- Use [established technical terms](look.md#screen-wording) such as Webhook, Commit and Route.
- Add a trend or chart only to answer a real question. Keep labels and
  hover values readable.
- Give each active surface one clear main action. Use at most one tinted
  `Button variant="primary"` on the page. Put creation in `Nav primary`.
  A frequent action starts at once with the value that fits the place, such as
  the open folder or the usual kind. People change it inside the draft. Do not
  ask before. Use `items` only for different resources without a common draft.
  With shared administration navigation, put a `floats` button in the list
  pane's head instead.
- Put the record action in its head and a creation form's save in its foot.
  Keep the action group at the top right. Move metadata and badges down first.
  On phones give `Workspace primary` the current action with its verb and
  the same choices. Collapse secondary actions to named icons or a menu.
  Reserve secondary buttons (neutral fill) for prominent page actions. Use quiet
  text or ghost controls in rows, lists and side columns.
- Keep a dialog to one task and one primary action without tabs.
  Use `SettingsDialog` for several categories, `SettingsBar` for related
  forms on a page and `UnsavedBar` for one draft.
- Mark delete, remove, revoke, disconnect and discard controls and menu
  entries as `danger`. Confirm irreversible work before starting it.
  Use `Dialog.confirm({ title, confirm, danger: true })` for destructive
  confirmations. Keep focus on the safe choice.
- Assigning oneself adds a person and removes nobody. An action that takes
  something from others says so in its name, such as "Take over".
- Describe a choice by its effect, not by an internal measure such as a token
  count. In everyday work, link to administration only for admins, and only
  where a setting or a decision of theirs holds up the task.
- Use [shared tips](primitives.md#overlays-dialog-menu-popover-toast) and a separate accessible name. Avoid native `title` tooltips.
  Reserve `variant="ai"` for assistant buttons. Name the verb alone.
  Use AI colour only for generated content and assistant actions.

**Lists and details**

- For reading and writing, prefer scoped global search beside creation in
  navigation. Keep local search for visible results. Follow [search and
  filters](list-queries.md#search-above-a-list-or-table). Start with a named
  funnel beside search.
- Leave as much [space above search](look.md#6-two-line-weights) as at the sides on desktop.
- Keep column headings visible as rows scroll. Use available width before
  wrapping or dropping important data. Offer personal widths and visibility
  for repeated work with many columns.
- Put Open and Delete as symbols in one trailing cell with [`rowAction`](primitives.md#table). Reveal both
  on row hover and keyboard focus. Keep backgrounds transparent and focus
  visible. Open turns blue and Delete red. Offer the same actions in a
  touch menu or the open record. Keep amounts beside actions. Move rare
  actions to a menu before stacking them.
- Derive the open record from the address. Render `Pane detail` only for
  that record. Give `back` a real list address. On phones the detail becomes
  the page. Let the host expose that one way back. Mark the desktop close
  button `closes`. Align details on [one left edge](look.md#5-the-open-object-has-a-tinted-head).
- Keep [history](primitives.md#digest) and [related details](recipes.md#list-detailtsx-a-list-beside-the-open-entry) open.
- Keep optional [Add actions](recipes.md#list-detailtsx-a-list-beside-the-open-entry) alike on one left edge.
- Use [`Select load`](recipes.md#owner-field) for people. A magnifier leads the field. Nothing opens on focus. Matches start with the first letter.
  For the few people of one team or space give it `openOnFocus`: the first page is there at once, under an arrow.
  Use `Lookup` for an open picker, plain `Select` for fixed choices and
  `Combobox` for suggested text. From 8 options on, a plain `Select` opens with
  its own search. Set `search={false}` when the options are only a first page.
  Give priority words their icon in choices and values.
  A status keeps its dot and word. Show all selected tags
  in both record and editor. Use `Inline wrap` and keep removal reachable.
  Follow [section heads](look.md#9-dense-not-busy) and [editable values](look.md#13-calm-surfaces-light-lines-no-grey-bands).
- Without a `<form>`, put `createTypedFields` around each `DateInput`,
  `TimeInput` and `DateTimeInput` and start the save handler with
  `if (!typed.check()) return;`. Text that is no date never reaches `onInput`,
  so the page would save the last one. A `DateTimeInput` with only a day or
  only a time passes `""`, which would delete the stored moment. The field
  says why by itself.
- A page that asks before leaving counts `typed.pending()` as a change: text
  that a date or time field refused, a day without its time, and text in the
  making are in no draft. `<typed.Fields name="due">` and `pending("due")`
  speak of one field, so a changed field counts once. "Discard" also calls
  `reset` of the field's `ref`.

**States**

- Centre a shared motif and one sentence in every empty content area,
  including a section within a page. Leave the title out: the sentence alone
  says what is the matter or what a person can do there, such as “Write the
  first note here.” Never glue a title and a sentence together. Only a whole
  page without a heading of its own, such as “Page not found”, has a title.
- Keep the sentence at most 352 px wide. Its action wraps with the text.
  Use at most one underlined `inlineAction` in `Empty`.
  Keep the motif in proportion without a frame or tint. Reserve a button
  for the first start. See [state props](primitives.md#states).
- Name the situation with `illustration={<Illustration name="…" />}`.
  The first entry defaults to `welcome`. Never draw an icon in a circle.
  With rows but no selection, let `Workspace` show `preview`.
  Just after someone finishes a queue, `Done` may show the `done` motif
  alone with a screen reader label.
- With no matches, keep the controls above the results. Remove the empty
  preview and its divider. For `search`, write `No results for “…”. You can
  {action}.` and underline “clear the search”. When filters hide everything,
  use `filter` and “clear the filters”.
- Only a menu, suggestion list, `Combobox`, `Lookup` or `Select` popover,
  or a single sidebar row gets one quiet line without a motif. Shared
  controls draw it. Never write that line yourself.
- `Failed` shows `error` by default. Put the underlined retry in the sentence.
  Beside visible content, use one line (`quiet`) for a failed action or
  next page. Preserve layout and offer [recovery](data.md).

**Shared parts**

Use named slots. Never set `class`, `style`, `size` or `gap` on a part. Keep app CSS inside
`Canvas`. Use the [matrix](#what-to-use-for-what) to choose a part.
Check [common combinations](primitives.md) and the
installed public types for the complete API. If a part falls short, keep
the nearest part, write `// k2b-ui gap: <what is missing>` there and report
it to the UI owner. Avoid local overrides. Verify the shared fix before
claiming parity.

### Numbers above a list

On a page that people open for its entries:

- Never put a large number, alone or in a row, above a list, a table or the
  content of a tab. The count belongs on the tab or on the entry in the
  sidebar. Only the filter bar may add, in quiet text,
  [how many entries match](list-queries.md#search-above-a-list-or-table).
- Make a value that reports work or sets a filter an item in
  [`Pending`](primitives.md#pending). Leave out any other value.
- Draw no line between `Pending`, the filter bar and the table.

[`Figures`](primitives.md#figures) stands at the top of a page that people open
to read this number, such as the balance of an account or the result of a
report. What the number is made of, such as the bookings, may follow below it.
A count of the entries below, or of those that wait, are new or are wrong, is
never such a number.

## What to use for what

The recipes are in `recipes/`. [Recipes](recipes.md) describes each one.

| You want to show | Use | Recipe |
| --- | --- | --- |
| an app's frame: sidebar, head, columns | `Workspace` with `sidebar`, `head`, `primary` | all |
| the app's sections in the sidebar | `Nav`; fold rare entries with `items`, unique names; one short entry `hint`; no group description, `action` icon + tooltip only ([long nav](look.md#long-navigation)) | `list-detail.tsx` |
| folders or pages in levels: in the sidebar; as rows (a folder's content); a choice in levels (a category) | a `Nav` group with `tree` (`load`, `loadMore` for what opens); `Table` with `rowKey` and `tree`; `List` with `selection` (`createCollectionSelection`), `onExpandedChange` and `Row value`, `level`, `expanded`, no controls in its rows | `tree.tsx`, `list-keys.tsx` |
| conversations in the sidebar and a chat thread (bubbles, events, day divider, internal note, anchored history, composer slot) | `Nav list phone="page"`; `Canvas` drawing with `Avatar`, `Text`, `Notice`, `Input` (thread/bubble/composer gaps) | `conversations.tsx` |
| views of the page, or areas of a record | `Tabs` in the head `Bar` or `Pane head`; link tabs go in `links` (after the views, behind one quiet line) with `href` + `endIcon` (normally `arrow-up-right`, choose another if that means something else); see [primitives](primitives.md) | `mail.tsx`, `record.tsx` |
| a hierarchy that matters | `Path` in the head `Bar start` | – |
| the number that people open the page to read, such as the balance of an account | [`Figures`](#numbers-above-a-list) | – |
| a live connection state | `StatusRow` | – |
| an exception on a row | `Row marks` with a `Chip status quiet` | `frame.tsx` |
| many like records, one per line; a row selected for pairing | `List` of `Row`; a list without a bound: `VirtualList` with `paging`; pairing uses `Row select={{ selected, mode: "tint" }}`: whole-row blue tint, no checkbox or border, and [no ink in the quiet lines beside it](look.md#6-two-line-weights); distinct from `current` (open) and `tick` (done) | `mail.tsx` |
| a record with a face (a base, a file, a table); an overview of such records with figures, people and a history; the first start of an app without data | `Mark` (`Row mark`, the `color` of a `Nav` item or of a tile); `Tiles variant="card"` (+ `create` for the new one); first start: `Pane center`, `Tiles perRow={4}` with `preview` and `onOpen`; tiles the person arranges (a start page's widgets): `Board` | `overview.tsx`, `start.tsx` |
| who did what; several people at once (a team, who has access) | `Digest timeline activity`; `Avatar.Stack` | `overview.tsx`, `home.tsx` |
| a short history beside a number | `Spark`; in a cell `Cells.Cell trend` | – |
| many like records with columns; a row that unfolds in place (an article's stock per warehouse); a short table whose columns explain themselves (an order's positions) | `Table`; rows without a bound: `virtual` and `paging`; unfolding: `expand` with a `rowKey`; no visible column heads: `head={false}` (nothing sorts, sizes or selects all rows then) | `table.tsx`, `table-expand.tsx`, `table-signs.tsx`, `table-without-head.tsx` |
| a word in a column with a small sign, such as the way of a payment or a state; not every state needs a sign, only one that helps to find the row | `Table` column `icon` | `table-signs.tsx` |
| grouped rows, selection across pages or a fixed first column | Give `Table` a stable `rowKey`. Use `group` for sections, `select` with `SelectionBar` for selection and `sticky` for the first column. | `article-table.tsx`, `receipt-table.tsx` |
| sorting and personal columns | [list queries](list-queries.md), `createTableLayout`, `ColumnMenu`, `readTableLayout` | `receipt-table.tsx` |
| editing a value in a table | Give the column a stable `id` and an `editor`. Return a `TableSaveResult` from the save. Use `readOnlyReason` to explain a lock. | `editable-table.tsx` |
| a searchable list with filters | [list queries](list-queries.md) | `filtered-table.tsx` |
| work due above a list, also as shortcuts for its filters | `Pending` in `Pane above` ([order above a table](list-queries.md#search-above-a-list-or-table)), one item per kind, `current` while its filter is set, no section when empty | `filtered-table.tsx` |
| filter values that load (people, groups) | a `lookup` field. `FilterBar` opens `Lookup` | `filtered-table.tsx` |
| several values edited on the value itself | `Picker` for changes in place, `Select multiple` for a form field, `Lookup` for a list that stays visible in a filter or panel | `form.tsx` (state `picker`) |
| people, groups or records chosen in a form or a dialog, one or several | `Select load={…}` in a `Field`, with `placeholder` and `noResults`, `multiple` for several; never a `Lookup`, whose list stays open between the fields | `form.tsx` (state `people`) |
| a period in a filter, a report or a column header | Use `field.dateRange` in a list query, `PeriodPicker` for a standalone pill or `PeriodPanel` for a custom trigger. | `period-picker.tsx` |
| saved views of a list | `FilterBar views` with the app's `ViewStore`s (cookie, own table, none); leave it out and nothing is saved | – |
| a month of events, an agenda in a narrow pane | `Calendar` directly in a `Pane` | `calendar.tsx` |
| planning from a day with hours over weeks up to a year, with zoom, moving and creating | `TimeCalendar` directly in a `Pane`, or in a `Canvas height="fill"` below a line of filters | – |
| a list beside the open entry | `Pane.Split` with a `Pane detail` | `list-detail.tsx` |
| a record (customer, contact); one whose tall head scrolls away and leaves its line (on the phone it goes whole, its actions at the way back) | `RecordHead` in the head, `Tabs`, `Pane side`; what its `kinds` say also stands in `Facts` (on the phone kinds give way to the name); `Pane headScrolls` with `RecordHead` as its `head`; over a table that scrolls itself (`Table virtual` or `sticky`) the head gives way to the rows down to its 60 px line on its own, no prop (on the phone it scrolls away with the rows); paging through the list it came from: `RecordHead pager` | `record.tsx`, `record-scroll.tsx` (state `paged`) |
| a record's record with a quiet line (a run) | `RecordHead mark meta`: the mark, the name, a quiet line under it ("Job · Mail · mail:import") in the head's 56 px; the line gives way on the phone | – |
| 2–4 key statements of a record | `Cells` with `Cells.Cell` | `record.tsx` |
| a titled part of a page | `Section` (title, count, ≤ 2 actions, `more`) | `record.tsx` |
| what belongs together (a delivery, a thread) | `Group`; `folded` when done | `record-groups.tsx` |
| the way of a record (arrived → … → paid); done in part, ended with its reason, a step’s document as a link | `Steps` (`partial`, `ended`, `href`) | `record-groups.tsx` (state `ways`) |
| the newest few on a first page | `Digest` | `record.tsx` |
| labels with values | `Facts` (`inline` for one line) | `record.tsx` |
| something wrong, waiting, a person's note, an internal note, an AI summary | `Notice` with `tone` (`bad`, `warn`, `note`, `neutral`, `ai`) | `list-detail.tsx` |
| one statement that stands out in a column (not a message) | `Band tone` with `Text` | – |
| something that needs this person | `Row yours` or `Chip yours` | `record-groups.tsx` |
| a form; a free text with suggestions while typing (a maker, a brand); a short form in a dialog, its labels beside the controls | `Field` / `Field.Row` (`Field.Swap` for fields that depend on a choice) with `Input`, `Select`, `DateInput`, `TimeInput`, `DateTimeInput`, `Check`, `Choice`; suggestions: `Combobox`, the app loads them; `Field.Beside` around a dialog's `Field`s | `form.tsx` (state `maker` for `Combobox`), `dialog-form.tsx` |
| an editor for rows of several fields (positions, bank accounts) | `RowBox`: one box per row, states on its cells, `Input` and `Select` in them; one value per row: a `Field` per value | `row-box.tsx` |
| several short values (domains, addresses), an image, a one-time code; code or a query, drawn by the app, with suggestions | `TagsInput`, `ImageInput`, `CodeInput` in a `Field`; `CodeField` (`line` with `CodeField.Token`, `popup` of `CodeField.Option`s) | `settings.tsx`, `code-field.tsx` |
| a number on a range, a colour or an icon | `Slider`, `ColorInput` or `IconInput` in a `Field`; an icon in a panel of your own: `IconPicker` | `settings.tsx` |
| stars to rate something (a visit); a given rating shown | `Rating` in a `Field` (`required`, hint, error); `Rating readOnly` | – |
| a settings page; a field that goes back to its default | a `SettingsCategory` per topic with `Setting` rows (`was` for an unsaved change, `default`, `rare` for the fold); `Field action` or `Setting action` ("Reset to default") | `settings-page.tsx`, `settings.tsx` |
| several categories of settings for one resource | Use `createSettings` with `SettingsDialog` in a window or `SettingsBar` on a page with its own address. | [Settings in a dialog](primitives.md#overlays-dialog-menu-popover-toast) |
| an answer that opens in place (a question in a FAQ) | `Disclosure` | `settings.tsx` |
| reading text, an email body, a page of Markdown | `Prose` | `content.tsx`, `mail.tsx` |
| attachments, media files, like records to press | `Tiles` | `content.tsx`, `mail.tsx` |
| the large view of a picture, video or PDF | `Lightbox` (`renderers={null}` on a page with `v2.css` alone) | – |
| a state, tag or count; one amount in a head or headline | `Chip`; table amounts default to plain right-aligned tabular numbers. Approved money-direction language may use row-weight `Chip amount` in rows, `--k2-amount-in`/`-out` and out `variant="mark"`; a `Table` draws both as a bare arrow and figure ([look rule 4](look.md#4-rows-keep-one-height)) | `table.tsx` |
| a banner across the top of a page or detail (a place's picture); `slim` above a task | `Cover` directly in the `Pane` (no `src`: no band) | – |
| a person's or agent's picture | `Person image` on `Avatar`, `RecordHead avatar`, `Row avatar` (initials stay while it loads or fails) | – |
| an action under way (saving, sending) | `Button busy`, `busy` on an `Action`; an action that cannot be taken now: `disabled`, with `reason` saying why; an action that can never apply to this record is left out | `actions.tsx` |
| two to four options whose difference people must understand before they choose | `Choice cards` with a `picture` per option, drawn from `Picture`; skill `cloud-ui`, "Choices in a dialog" | – |
| an individual action or choice on a single surface | [TileButton](primitives.md#tilebutton) | `tile-buttons.tsx` |
| a toggle that is on or off (favourite, reply to all) | `Button pressed` (`true` on, `false` off) | `actions.tsx` |
| a token, key or ID to read and copy; a command or code to copy (a terminal's output) | `Facts` item with `mono` and `copy`; `Code` (`terminal`) | – |
| a free drawing (map, plan) | `Canvas` inside a primitive | `content.tsx`, `record.tsx` |
| a chart in a v2 screen | `Chart` from `@k2b/ui` (data types in `@k2b/ui/charts`) with `style={{ height: "100%" }}` in a `Canvas` with `height`, directly in its `Section`; loading, failed or no data: `Loading`, `Failed` or `Empty` inside it | – |
| free space or no matches | [states](#before-building-a-screen), `Empty` with the matching motif and one sentence | `illustrated-states.tsx` |
| server data and changes | [data](data.md) | `states.tsx` |
| a simple search in a head | `HeadSearch` with `label`, `value` and `onInput`. It supplies the icon, keyboard shortcut and hint. For lists with filters, use the search row below the tabs | – |
| a search beside the filter button | `Input type="search"` in `FilterBar search`, with `statements="below"` | `filtered-table.tsx` |
| a link that opens in place | `href` plus `onNavigate` on rows, tabs, nav entries, actions, buttons, chips | – |
| more actions behind "…", or a choice of actions behind a button; a shortcut (⌘ K, Ctrl + K) | `Menu` with `items` (submenus, ticks, `danger`, one `accent` entry in a palette colour, `keys: menuKeys("mod+d")`); a column's keys ("↑ ↓ Move") `StatusRow shortcuts` (not on touch); elsewhere `Kbd keys="mod+k"`; the page's head runs `keyboardPlatformScript` from `@k2b/ui` so a Mac shows ⌘ from the first paint | `actions.tsx`, `list-keys.tsx` |
| the same actions on a right-click or a long press on a row | `Menu.Context` around the `Row`, plus a `Menu` in its `end` | `actions.tsx` |
| a small panel behind a button (a preview, details) | `Popover` with `title` and `content` | [Popover](primitives.md#overlays-dialog-menu-popover-toast) |
| a short hint on a button | an icon button says its `label` by itself; other words: `Button tip`; a small preview: `Popover tip` around the `Button`; a symbol you draw yourself: `data-k2-tip={tipText()}`, never `title` | `actions.tsx` |
| "done" after an action, with a way back | `useToast()`, then `toast(text, { undo })` | `dialogs.tsx` |
| a short task above the page (invite, save as a template) | `Dialog` with `title`, `foot`, `open`; a sheet on the phone | `dialogs.tsx` |
| a question before something that cannot be taken back; one that takes something away (delete, remove, revoke, disconnect, discard), also when a trash can bring it back | `await Dialog.confirm({ title, confirm })`; `danger: true` for the red button (the `confirm-danger` check asks for it) | `dialogs.tsx` |

## The rules

1. **One part per need.** A screen MUST use the part that the table names. It MUST NOT build a second way.
2. **Parts own spacing, lines, and type.** A screen MUST NOT set a gap, a padding, a font size, a `class`, or a `style` on a part. App CSS MUST stand only inside a `Canvas`.
3. **Fixed places.** Content MUST go into a named slot, such as `head`, `status`, `sidebar`, `start`, `end`, `actions`, or `marks`. A plain `<div>` MUST NOT stand in a `Pane`.
4. **Variants carry meaning.** `tone`, `status`, and `variant` MUST state a meaning: ok, waiting, wrong, AI, yours. They MUST NOT set a size.
5. **Link once per screen.** Each record MUST have one link on a screen. A linked row MUST NOT hold an inner link. [Content links](look.md#content-links) owns the details.
6. **One baseline per row.** Follow [row typography and wrapping](look.md#4-rows-keep-one-height).
7. **Round and square.** A control that a person presses is round: buttons, chips, inputs, tiles. A part that structures is square: panes, bands, sections, groups. Keep headings on the surface without grey bands. Give colour to the sign and keep ordinary text in normal ink ([calm surfaces](look.md#13-calm-surfaces-light-lines-no-grey-bands)).
8. **Two lines.** The clear line (`--k2-line`) parts regions, sections, and groups. The quiet line (`--k2-line-subtle`) parts the rows of a list, and a `Table` draws its own line between rows and between columns. A screen MUST NOT add a line. [Two line weights](look.md#6-two-line-weights) owns the measures of lines, group heads, tabs, and filter rows.
