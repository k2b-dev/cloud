# Rules and the choice of parts

The words MUST, MUST NOT, SHOULD, SHOULD NOT, and MAY have the meaning of RFC 2119.
[Primitives](primitives.md) lists every prop and place of each part.

## What to use for what

The recipes are in `recipes/`. [Recipes](recipes.md) describes each one.

| You want to show | Use | Recipe |
| --- | --- | --- |
| an app's frame: sidebar, head, columns | `Workspace` with `sidebar`, `head`, `primary` | all |
| the app's sections in the sidebar | `Nav`; fold rare entries with `items`, unique names; one short entry `hint`; no group description, `action` icon + tooltip only ([long nav](look.md#long-navigation)) | `list-detail.tsx` |
| folders or pages in levels: in the sidebar; as rows (a folder's content); a choice in levels (a category) | a `Nav` group with `tree` (`load`, `loadMore` for what opens); `Table` with `rowKey` and `tree`; `List` with `selection` (`createCollectionSelection`), `onExpandedChange` and `Row value`, `level`, `expanded`, no controls in its rows | `tree.tsx`, `list-keys.tsx` |
| conversations in the sidebar and a chat thread (bubbles, events, day divider, internal note, anchored history, composer slot) | `Nav list phone="page"`; `Canvas` drawing with `Avatar`, `Text`, `Notice`, `Input` (thread/bubble/composer gaps) | `conversations.tsx` |
| views of the page, or areas of a record | `Tabs` in the head `Bar` or `Pane head`; link tabs go in `links` (after the views, behind one quiet line) with `href` + `endIcon` (normally `arrow-up-right`, choose another if that means something else); see [primitives](primitives.md) | `mail.tsx`, `record.tsx` |
| where a sub-page stands | `Path` in the head `Bar start` | – |
| the one main statement and key figures | `StatusRow` in `Pane status` | `table.tsx` |
| an exception in the statement ("1 without access") | `StatusRow marks` with a `Chip status` | – |
| many like records, one per line; a row selected for pairing | `List` of `Row`; a list without a bound: `VirtualList` with `paging`; pairing uses `Row select={{ selected, mode: "tint" }}`: whole-row blue tint, the same quiet divider as every row, no checkbox or border; distinct from `current` (open) and `tick` (done) | `mail.tsx` |
| a record with a face (a base, a file, a table); an overview of such records with figures, people and a history; the first start of an app without data | `Mark` (`Row mark`, the `color` of a `Nav` item or of a tile); `Tiles variant="card"` (+ `create` for the new one); first start: `Pane center`, `Tiles perRow={4}` with `preview` and `onOpen`; tiles the person arranges (a start page's widgets): `Board` | `overview.tsx`, `start.tsx` |
| who did what; several people at once (a team, who has access) | `Digest activity`; `Avatar.Stack` | `overview.tsx`, `home.tsx` |
| a short history beside a number | `Spark`; in a cell `Cells.Cell trend` | `home.tsx` |
| many like records with columns; a row that unfolds in place (an article's stock per warehouse); a short table whose columns explain themselves (an order's positions) | `Table`; rows without a bound: `virtual` and `paging`; unfolding: `expand` with a `rowKey`; no visible column heads: `head={false}` (nothing sorts, sizes or selects all rows then) | `table.tsx`, `table-expand.tsx`, `table-without-head.tsx` |
| grouped rows, selection across pages or a fixed first column | Give `Table` a stable `rowKey`. Use `group` for sections, `select` with `SelectionBar` for selection and `sticky` for the first column. | `article-table.tsx`, `receipt-table.tsx` |
| sorting and personal column widths or visibility | Bind each sortable column with `tableOrder({ query, state, onChange }).by("field")`. Use `createTableLayout` for the columns, `ColumnMenu` for choices and `readTableLayout` on the server for reloads. | `filtered-table.tsx`, `receipt-table.tsx` |
| editing a value in a table | Give the column a stable `id` and an `editor`. Return a `TableSaveResult` from the save. Use `readOnlyReason` to explain a lock. | `editable-table.tsx` |
| a searchable list with filters | Declare `defineListQuery` once. Use `FilterBar search={…} statements="below"`, count in the active tab and `display` on the right. Sort by column header or use `ListOrder sort="icon"` for tiles. | `filtered-table.tsx`, [list queries](list-queries.md) |
| work due above a list | `Pending` in the same scrolling pane, one item per kind, no section when empty | `filtered-table.tsx` |
| filter values that load (people, customers) | a `lookup` field: `FilterBar` opens `Lookup` | `filtered-table.tsx` |
| people, groups or records chosen in a form or a dialog, one or several | `Select load={…}` in a `Field`, with `placeholder` and `noResults`, `multiple` for several; never a `Lookup`, whose list stays open between the fields | `form.tsx` (state `people`) |
| a period in a filter, a report or a column header | Use `field.dateRange` in a list query, `PeriodPicker` for a standalone pill or `PeriodPanel` for a custom trigger. | `period-picker.tsx` |
| saved views of a list | `FilterBar views` with the app's `ViewStore`s (cookie, own table, none); leave it out and nothing is saved | – |
| a month of events, an agenda in a narrow pane | `Calendar` directly in a `Pane` | `calendar.tsx` |
| a list beside the open entry | `Pane.Split` with a `Pane detail` | `list-detail.tsx` |
| a record (customer, contact); one whose tall head scrolls away and leaves its line (on the phone it goes whole, its actions at the way back) | `RecordHead` in the head, `Tabs`, `Pane side`; what its `kinds` say also stands in `Facts` (on the phone kinds give way to the name); `Pane headScrolls` with `RecordHead` as its `head`; over a table that scrolls itself (`Table virtual` or `sticky`) the head gives way to the rows down to its 60 px line on its own, no prop (on the phone it scrolls away with the rows); paging through the list it came from: `RecordHead pager` | `record.tsx`, `record-scroll.tsx` (state `paged`) |
| a record's record with a quiet line (a run) | `RecordHead mark meta`: the mark, the name, a quiet line under it ("Job · Mail · mail:import") in the head's 56 px; the line gives way on the phone | – |
| 2–4 key numbers side by side | `Cells` with `Cells.Cell` | `record.tsx` |
| a titled part of a page | `Section` (title, count, ≤ 2 actions, `more`) | `record.tsx` |
| what belongs together (a delivery, a thread) | `Group`; `folded` when done | `record-groups.tsx` |
| the way of a record (arrived → … → paid); done in part, ended with its reason, a step’s document as a link | `Steps` (`partial`, `ended`, `href`) | `record-groups.tsx` (state `ways`) |
| the newest few on a first page | `Digest` | `record.tsx` |
| labels with values | `Facts` (`inline` for one line) | `record.tsx` |
| something wrong, waiting, a person's note, an internal note, an AI summary | `Notice` with `tone` (`bad`, `warn`, `note`, `neutral`, `ai`) | `list-detail.tsx` |
| one statement that stands out in a column (not a message) | `Band tone` with `Text` | – |
| something that needs this person | `Row yours` or `Chip yours` | `record-groups.tsx` |
| a form; a free text with suggestions while typing (a maker, a brand); a short form in a dialog, its labels beside the controls | `Field` / `Field.Row` with `Input`, `Select`, `DateInput`, `TimeInput`, `DateTimeInput`, `Check`, `Choice`; suggestions: `Combobox`, the app loads them; `Field.Beside` around a dialog's `Field`s | `form.tsx` (state `maker` for `Combobox`), `dialog-form.tsx` |
| an editor for rows of several fields (positions, bank accounts) | `RowBox`: one box per row, states on its cells, `Input` and `Select` in them; one value per row: a `Field` per value | `row-box.tsx` |
| several short values (domains, addresses), an image, a one-time code; code or a query, drawn by the app, with suggestions | `TagsInput`, `ImageInput`, `CodeInput` in a `Field`; `CodeField` (`line` with `CodeField.Token`, `popup` of `CodeField.Option`s) | `settings.tsx`, `code-field.tsx` |
| a number on a range, a colour or an icon | `Slider`, `ColorInput` or `IconInput` in a `Field` | `settings.tsx` |
| stars to rate something (a visit); a given rating shown | `Rating` in a `Field` (`required`, hint, error); `Rating readOnly` | – |
| a settings page; a field that goes back to its default | `Cells` for the state over `Setting` rows (`was` for an unsaved change); `Field action` or `Setting action` ("Reset to default") | `settings-page.tsx`, `settings.tsx` |
| several categories of settings for one resource | Use `createSettings` with `SettingsDialog` in a window or `SettingsBar` on a page with its own address. | [Settings in a dialog](primitives.md#overlays-dialog-menu-popover-toast) |
| an answer that opens in place (a question in a FAQ) | `Disclosure` | `settings.tsx` |
| reading text, an email body, a page of Markdown | `Prose` | `content.tsx`, `mail.tsx` |
| attachments, media files, like records to press | `Tiles` | `content.tsx`, `mail.tsx` |
| the large view of a picture, video or PDF | `Lightbox` (`renderers={null}` on a page with `v2.css` alone) | – |
| a state, tag or count; one amount in a head or headline | `Chip`; table amounts default to plain right-aligned tabular numbers. Approved money-direction language may use row-weight `Chip amount` in rows, `--k2-amount-in`/`-out` and out `variant="mark"` ([look rule 4](look.md#4-rows-keep-one-height)) | `table.tsx` |
| a banner across the top of a page or detail (a place's picture); `slim` above a task | `Cover` directly in the `Pane` (no `src`: no band) | – |
| a person's or agent's picture | `Person image` on `Avatar`, `RecordHead avatar`, `Row avatar` (initials stay while it loads or fails) | – |
| an action under way (saving, sending) | `Button busy`, `busy` on an `Action`; an action that cannot be taken now: `disabled`, with `reason` saying why | `actions.tsx` |
| an individual action or choice on a single surface | `TileButton` with `onClick` or `href`. Use `type="radio"` with a shared name and selection, or `type="checkbox"` for independent choices. The parent lays out the tiles. | `tile-buttons.tsx` |
| a toggle that is on or off (favourite, reply to all) | `Button pressed` (`true` on, `false` off) | `actions.tsx` |
| a token, key or ID to read and copy; a command or code to copy (a terminal's output) | `Facts` item with `mono` and `copy`; `Code` (`terminal`) | – |
| a free drawing (map, plan) | `Canvas` inside a primitive | `content.tsx`, `record.tsx` |
| a chart in a v2 screen | `Chart` from `@k2b/ui` (data types in `@k2b/ui/charts`) with `style={{ height: "100%" }}` in a `Canvas` with `height`, directly in its `Section`; loading, failed or no data: `Loading`, `Failed` or `Empty` inside it | – |
| nothing to show yet | `Empty` with a shared `Illustration`, a `title` and an `inlineAction` in the sentence, including in a section | `illustrated-states.tsx` |
| server data: a change, a later load | a mutation bound to `Button mutation` ([data](data.md)); a later load that replaces the result: `Loading rows lines`, `Table loading`, `Facts loading`, `Cells.Cell loading`; exact result geometry and reserved bands; quiet refetch, load-more and empty rules: [loading](look.md#loading-without-real-content) | `mockup/starter.html` |
| data that never loaded; a failed refresh beside content that stays | `Failed` holds the sentence + retry; the hero only the number or "–" + one short word. Beside kept content a `Notice tone="bad"` with a retry, mounted through the retry; a failed next page under `paging` reports itself ([failed loads](data.md#failed-loads)) | `states.tsx` |
| a simple search in a head | `HeadSearch` with `label`, `value` and `onInput`. It supplies the icon, keyboard shortcut and hint. For lists with filters, use the search row below the tabs | – |
| a search beside the filter button | `Input type="search"` in `FilterBar search`, with `statements="below"` | `filtered-table.tsx` |
| a link that opens in place | `href` plus `onNavigate` on rows, tabs, nav entries, actions, buttons, chips | – |
| more actions behind "…", or a choice of actions behind a button; a shortcut (⌘ K, Ctrl + K) | `Menu` with `items` (submenus, ticks, `danger`, one `accent` entry in a palette colour, `keys: menuKeys("mod+d")`); a column's keys ("↑ ↓ Move") `StatusRow shortcuts` (not on touch); elsewhere `Kbd keys="mod+k"`; the page's head runs `keyboardPlatformScript` so a Mac shows ⌘ from the first paint | `actions.tsx`, `list-keys.tsx` |
| the same actions on a right-click or a long press on a row | `Menu.Context` around the `Row`, plus a `Menu` in its `end` | `actions.tsx` |
| a small panel behind a button (a preview, details) | `Popover` with `title` and `content` | `actions.tsx` |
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
6. **One baseline per row.** A row MUST use at most two type styles. An accent MUST be colour or weight, not both. A name MUST NOT be cut: it wraps between words. [Rows](look.md#4-rows-keep-one-height) owns the details.
7. **Round and square.** A control that a person presses is round: buttons, chips, inputs, tiles. A part that structures is square: panes, bands, sections, groups. Keep headings on the surface without grey bands. Give colour to the sign and keep ordinary text in normal ink ([calm surfaces](look.md#13-calm-surfaces-light-lines-no-grey-bands)).
8. **Two lines.** The clear line (`--k2-line`) parts regions, sections, and groups. The quiet line (`--k2-line-subtle`) parts rows. A screen MUST NOT add a line. [Two line weights](look.md#6-two-line-weights) owns the measures of lines, group heads, tabs, and filter rows.

## The main actions

- A page MUST have at most one `Button variant="primary"`. Use its light tint at rest and let the button fill on hover or press.
- The action that creates a record MUST be `Nav primary`. Exception: a sidebar that serves many lists, such as the one `AdminWorkspace` builds, takes no `Nav primary`. The action of one list MUST then be a `Button` with `floats` in that list pane's `head`, at the end of its title row.
- `Workspace primary` floats on the phone. On a list, it MUST be the creating action of that list, with the same `items`. While a record is open, it MUST be the main action of that record.
- `Nav primary` SHOULD take a `label` that fits the view and SHOULD NOT take `items`. A draft changes its kind inside the draft. `items` MAY list actions that create different resources without a common draft, such as an upload and a new folder.
- The recipe `files` passes only one of its two creating actions to `Workspace primary`. The recipe `actions` offers kinds of one draft as `items`. Do not copy those parts.
- The main action of the open record MUST be the primary button in its head.
- A head that only names the place (a path, a search) MUST be left out, also when the mockup draws it.
- An action of the assistant MUST be `Button variant="ai"`. Its label MUST be the verb alone and MUST NOT name the assistant. It MAY stand beside the primary button.
- A settings page MUST use `UnsavedBar` for one draft or `SettingsBar` for several forms that save together. See `settings-page.tsx` in the [recipes](recipes.md).
- A form that creates a record MUST have its save as the one primary button in the `foot` of its pane.
- A regular dialog or sheet MUST keep one primary action and MUST NOT hold tabs. For settings in several categories, use [`SettingsDialog`](primitives.md#overlays-dialog-menu-popover-toast).

## Address

- The open entry of a list MUST be in the address. The screen MUST render `Pane detail` only while the address names an entry.
- The `back` of the detail MUST have an `href` to the list without that entry. A row MUST open with `href`; `onNavigate` MAY open it in place.

## Failures and gaps

- [Failed loads](data.md#failed-loads) owns which part reports a failed load.
- A connection that retries on its own MUST say so in the `StatusRow`, without a button. A failure that a person must fix MUST be a `Notice` that names the action.
- These parts do not exist: a chat composer, the menus of the Markdown editor in the v2 look, a code block with highlighting, an assistant message. For each, the screen MUST use the nearest part and a `k2b-ui gap` comment.
- Filters, sorts, and groups MUST follow [list queries](list-queries.md).
