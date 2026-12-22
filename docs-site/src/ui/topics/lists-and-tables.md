---
thumbnail: table
---

# Lists and tables

Many things of one kind. Use a `List` when each entry reads as a line of text, a `Table` when people compare values across rows. Both open an entry by its address.

A quiet underline marks the title of a `Row` with `href` or `onOpen` and the first line of the first data cell in a `Table` with `open`. Completed tasks stay struck through. The line becomes stronger on hover and keyboard focus. A separate button in the row has its own feedback. If only one value leads somewhere, use `Text href` on that value and leave the row itself without a destination.

Each line shares one text baseline across its cells and end; icons centre on the text, and lead marks stay centred beside multi-line cells. In a table, the lead cell's words centre on its mark and line up with the neighbouring columns, with or without selection. Keep a row to at most two type styles (font, size, weight); colour carries quiet and state inside them, and an accent is colour OR weight, never both. Numbers in a table's cells and at a row's end use tabular figures, a title or a sentence does not. Codes such as `B-05-1` use the row font; units keep its size, only quiet. Reserve monospace for a `Facts` value read or copied sign by sign. Give names and codes room, wrap at word boundaries or hide a lesser column on narrow widths; never cut them mid-word.

Quiet status chips inherit the row's weight, including warning and failure states in `Row states`. Their colour and mark carry the state, so they add no third type style.

## A table to compare

Open invoices with a status row: the lead says how many, the figures follow, the filter sits at the end. Each row opens its invoice and has one deed. Switch the state: empty, loading and failed stand where the rows would stand, and nothing above them moves.

<Example recipe="table" height="440" default="Rows" />

In lists and tables, a `Mark` loads its image as it approaches the viewport.
Its symbol holds the same space while the image loads and if the request fails.
The picture in a record header loads immediately.

## Articles and returns

Select the loaded articles and choose all 156 results. Clear one checkbox, switch to tiles and change the location of the other 155. The selection keeps the exception even when another page arrives. Search for a different set of articles to clear the selection.

Open [Articles](/en/ui/v2/recipe/article-table), [Receipts](/en/ui/v2/recipe/receipt-table) or [Orders](/en/ui/v2/recipe/filtered-table) in a separate tab. Hide a column, drag a divider and run a search. Reload to see the same layout and results from the first render. The address holds the confirmed list choices. The browser keeps column preferences separately for each table. Named example states always start from their own settings.

Try [a slow article sort](/en/ui/v2/recipe/article-table?state=sortError) or
[a slow receipt sort](/en/ui/v2/recipe/receipt-table?state=sortError).
Press a column heading. The first request fails, leaving the current rows,
totals and order visible. Retry to see the new order.

In Returns, Anton Keller has 19 articles. The first page contains 18 of them. The arrow folds the group. The name opens his returns. Back restores the list, including collapsed groups. The picture opens the article and the information button opens a separate preview. In Read only, both still work without selection controls.

<Example recipe="article-table" height="680" default="Articles" />

## Receipts by due date

The list has no tabs. Search for “Falk” to see the count and totals change across the whole ledger. In Sticky, scroll past a due date to see the next heading take its place. In Page error, retry the interrupted page while the existing receipts remain available.

<Example recipe="receipt-table" height="640" default="Due date" />

## Edit one cell

Open [an amount](/en/ui/v2/recipe/editable-table?state=amount) and confirm 1450. Check the net amount in the same row. Try [a choice](/en/ui/v2/recipe/editable-table?state=choice) or [a date](/en/ui/v2/recipe/editable-table?state=date). The first confirmation changes the draft. The check mark saves it.

In [Conflict](/en/ui/v2/recipe/editable-table?state=conflict), compare your draft with the amount another person saved. In [Retry](/en/ui/v2/recipe/editable-table?state=retry), save the same draft again. In [Revoked](/en/ui/v2/recipe/editable-table?state=revoked), you can still copy the draft while the row remains readable.

<Example recipe="editable-table" height="640" default="Orders" />

## A list beside the open entry

Sources of Pulse: two-line rows, the open one tinted, its detail beside the list. The open entry is in the address, so reload and back show the same. On the phone the detail leaves and an entry opens as its own page.

<Example recipe="list-detail" height="560" default="Open" />

`Row select={{ selected, mode: "tint" }}` marks the row currently chosen for pairing with the selection tint and `aria-current`, without a checkbox or selection keys; the application owns changing the choice.

## Folders as a tree

Files with its folder tree: the sidebar's `Nav` group takes a `tree`, the table takes `tree` for rows in levels. The open folder comes from the address, so the way to it stands open on the server's page. The arrow, or Right and Left, folds a folder without opening it; a press on its name opens it. Load only what opens: a folder loads its children the first time it opens (`load`). A paged level loads as its end approaches, with placeholder rows while waiting and `Failed` with retry if loading fails.

<Example recipe="tree" height="560" />

## A list the keyboard walks

A category picker: the categories stand in levels in a `List` with `selection` and `onExpandedChange`. The Tab key enters the list once, on the chosen category. The arrows move the choice; a row's arrow or → opens a level, ← closes it or goes back to the level above. The chosen category shows beside the list with the picker's one deed. The open levels and the choice belong to the app; keep them in the address, so reload and back show them again.

<Example recipe="list-keys" height="560" default="Chosen" />

## A row that unfolds

Articles with their stock: a row unfolds in place and shows its stock per warehouse under it, without leaving the table. One row is open at a time; the row and the rows above it stay where they are. Switch the state: no row open, or the last row open.

<Example recipe="table-expand" height="560" default="Open" />

## A table without its head

The four items in a quote show quantities with their units and a calculated total. `head={false}` keeps the column names for assistive technology and starts the section with its first item. The loading state reserves the same rows.

<Example recipe="table-without-head" height="440" default="Positions" />

## List or table?

### List

- Each entry reads as one thing: a message, a source, a task.
- One to three lines per entry, a time, a few marks.
- A detail opens beside it (`Pane.Split`).

### Table

When a table scrolls within a column, give its own viewport a unique history key, for example
`<Table scrollKey="orders-rows" … />`. Keep the surrounding `Pane` and the phone stack
(`Pane.Split`) on separate keys. The page can then restore each region on Back and Forward.

Give a table `rowKey={(row) => row.id}` for quiet refreshes. Matching keys keep their mounted rows, selection and the table's row-opening control when a fresh response supplies new row objects. Reordering moves the existing rows, adding a key mounts one row, and removing a key unmounts it. This applies to the desktop table, its `phone` form and mounted virtual rows. Virtualization still recycles rows outside the window unless they hold focus. Without `rowKey`, replacing row objects remounts their rows.

Cell and `phone` callbacks receive the app's current row object, preserving object identity for `===`, `Set` and `indexOf`. Replacing a row object rerenders that row's callback contents; retaining the same object skips that refresh work. The row-opening control keeps focus, but focus and open menus inside app-owned callback contents can be lost when those contents rebuild. Keep a context menu outside the callbacks when it must survive a refresh.

Use unique row keys. If a response repeats a key, the first row wins; development builds warn once per table. Group headings also keep their mounted action and its focus across refreshes with matching group keys, while their content updates.

Use `rowAction` for a shortcut such as an article preview. Give each button a label that identifies the row. Screen readers also announce the localized column heading “Actions”. The same action works in the phone row and as `action` on a media tile. Keep the main destination in `open`. A phone row keeps its picture beside the selection box, so a press on the picture still opens the article.

- People compare values down a column: amounts, dates, states.
- They sort by a column, select many rows or group them.
- On the phone it becomes two-line rows (`phone`). A table with `phone` takes those rows in any pane narrower than 480 px or than its columns' declared widths (with the rows' "…"), so it never scrolls sideways and cuts its last columns. A width that a grip or a kept width gave a column does not count, so dragging a grip never turns the table into rows in the middle of the move; a large table (`select`, `sticky`) keeps scrolling sideways.

`Chip amount="in"` shows text on the surface, `amount="out"` secondary text on n100; both keep a control border and a direction arrow. Supply the sign in the text. An app can set `--k2-amount-in` and `--k2-amount-out` on its scope to readable text colours; the badge derives a 10% tint from that ink on its neutral ground. Without those tokens the neutral colours stay. Supply theme-specific inks that keep at least 4.5:1 on the tint and surface; for example teal `#0f766e` in light / `#5eead4` in dark and violet `#6d28d9` / `#c4b5fd`.

`variant="mark"` keeps only the arrow in a circle and the number, with a transparent outer ground. Both variants can stand in a table or list row and inherit the row's type, so the state adds no third type style. In a table's end column and at a row's end or time, the mark keeps the badge's end padding, so the figures of money in and out end on one edge in one column, and their boxes end on the column's edge. The arrow's accessible name says “incoming” or “outgoing” (German: “eingehend” or “ausgehend”) in the inherited locale.

```tsx
<Chip amount="in">+ 1.250,00 €</Chip>
<Chip amount="out" variant="mark">− 532,30 €</Chip>
```

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### List

For a message list, use `<List messages>` and give each `Row` an `href`,
`lines={[sender, subject, preview]}`, `unread` and `message={{ state, detail, toggle }}`.
The link names the sender, subject and localized read state. A shortened sender
or subject shows the full text on hover. Use `detail` for context such as the
sender’s email address. Set `message.toggle` to `{ label, onClick, disabled }` to change the read state separately from opening or selecting a row.
Omit it for a read-only indicator. The selection box keeps its own space beside
the avatar.

Many like things, one per line; `label` names it. Every pair of rows parts with the same quiet line, including selected, current and tinted rows. The open row takes the tint of the app the rows belong to (`color`, the page's app by default); a row chosen in a selection is blue. Lists and tables, including grids, end without a line.

A list set into a column of other content, such as who has access in a settings section, is `flush`: its rows start and end at the column's edge, as the words above and below them do, and every face and mark leads at 22 px, on the phone too. A list that fills a pane or a column of its own keeps the page's edge and its faces at their own size.

For a history entry, `<Row lines={[event, note, date]} wrapMiddle />` lets the note wrap in the regular row style. The title and quiet date each stay on one line. Without `wrapMiddle`, all three lines stay single. `List cut` and `VirtualList` always keep the fixed layout.

In a row of one or two lines the title wraps, because it is what the row is about. A list of many like rows whose titles differ in length, such as file names or subjects, is `cut`: every line of its rows stays on one line and is cut with "…" at its end, as in a `VirtualList`, so the rows keep one height. The full title still names the row, and a link in a cut line keeps its whole focus ring.

A row that can be chosen (`select`) shows its box under the pointer and with the keyboard's focus, over its symbol, person or dot and in their place, so nothing moves; while anything is chosen (`active`) every row shows it. A click on the box with Shift, and Shift with an arrow key, mark a range (`range`): the app sets every row from the last one changed without Shift up to this one to `selected`. Space chooses the row. A row with `drag` can be dragged with the mouse onto a sidebar place with `drop: navDrop({ accepts, onDrop })`, such as a mail onto a folder; the place shows that it takes it, and one that refuses stays as it is. Offer the same move in the row's menu for the keyboard and the phone.

Set `Row select.unavailable` to the reason a row cannot be selected. Its disabled checkbox appears under the same conditions as other selection boxes, with the reason as its tip and accessible description: on hover, on the keyboard focus of the box or its row, and on a tap. The row still opens. Space leaves it alone and Shift+arrow skips it. The app also skips unavailable rows when applying a range. For a table, `select.unavailable(row)` returns that reason or `undefined`; select-all replaces the selection with the eligible visible keys; clearing it clears the selection, also while no row or only unavailable rows show. If a selected row becomes unavailable, the app must remove its key from the controlled selection.

When a row that holds the focus goes away (deleted, moved to the trash, filtered out, removed by a live update), the focus does not fall to the page. It goes to the same control of the next row, else of the previous row, both as they stood before the change; rows that go with it at once are skipped. The same control is the one in the same slot of the neighbour, whatever its words say now: the row's link or button that opens it, its selection box, its tick, or its `action`. For a control that the app draws inside a row (in `end` or a cell), it is the neighbour's one control of the same element, role and accessible name, when there is exactly one. The name comes from the elements that `aria-labelledby` names, else `aria-label`, else the control's words, else `title`; a control without a name, or with a label that cannot be found, matches nothing. Otherwise the focus goes to the link or button that opens the row. A row without one (a `Row` without `href` or `onOpen`, a `Table` without `open`) takes the focus itself, with a ring drawn inside its edge, until the focus moves on. A `Table` without `rowKey` knows its rows by their objects, so a row's place never names another row. A refresh that loads new objects for the same rows therefore loses their identity: the focus then goes to the row at the same place, and nothing is announced. Give a table `rowKey` when its refreshes replace the row objects, so the focus stays with the same logical row. When no row is left, the focus goes to the list or table itself (`tabindex="-1"`), or to the table's `empty` state where that takes the table's place, which announces "No entries left." in the page's language. A row that goes while the focus is elsewhere moves nothing, and focus that the app already placed stays where it is. `List` does this for its rows (`Row` directly in it), `VirtualList` and a `Table` with `virtual` or `paging` take the neighbour from their data, also when the focused row stood far outside the visible window, and the phone form of a `Table` does the same as its desktop form. The focus moves without scrolling, except to mount a neighbour outside the window; the app moves no focus itself.

With `keys`, `onExpandedChange` or `selection` the keyboard walks the rows of a list; each row needs a `value`. The list is one stop of the Tab key: the row last focused, else the chosen one, else the first. When that row goes, another row takes the stop. The list itself takes the focus too and hands it on to that row, so `list.focus()` in a script and a test that presses keys on the list (`getByRole("listbox").press("ArrowDown")`) reach the rows; it is no stop of the Tab key of its own. A press of the mouse or a finger outside the rows, such as on a group's head, hands the focus on without scrolling, so the place being read stays. ↑ and ↓ move one row, Home and End go to the first and last, and nothing wraps. Without `selection`, keys with Ctrl, Alt or Cmd belong to the page. Enter calls `keys.onAction(value)`; without it Enter follows the row's own link. With `onExpandedChange` the list is a tree: a row with `expanded` opens a level. Its arrow, as in a `Table tree`, opens and closes the level without choosing the row; → opens it and then enters it, and ← closes it or goes back to the row above. The words of every row at one level start at one edge, with an arrow or without. The app shows the rows of an open level, each with its `level`. `selection` takes a `createCollectionSelection` and chooses as a `DataTable` does: a press chooses one row, Ctrl or Cmd adds or removes one, and Shift chooses a range; the arrows move the choice and Shift with an arrow extends it; Space chooses the focused row, Ctrl+A chooses all and Escape clears. Ctrl or Cmd with an arrow, Home or End moves the focus and keeps the choice, as in a `DataTable`; keys with Alt still belong to the page. A row that `isDisabled` refuses stays in the walk, says `aria-disabled` and is not chosen. With `checklist` a press adds or removes a row and the arrows only move the focus. Assistive technology hears a `tree` or a `listbox` with `aria-selected`, and the row's link is no stop of its own. A row of such a list holds no controls (`end`, `action`, `select`, `tick`). Without these props a list stays a list, and its links stay stops of the Tab key.

<Props of="List" />

A long list in parts of one kind, such as an activity by day or the members of a group as people and agents, takes `ListGroup` between its rows: a head in the row's type with its count quiet beside it ("Heute 20"), the clear line and 16 px of air above it, no line under it, so groups part more strongly than rows and no two lines meet. The count is a number in the page's language. Optional `action` adds one quiet text action at the end of the head's line, on the same baseline. The head supplies its small size, as `Tools` does; no size prop is needed. Parts that are read on their own, with their own head and deeds, are `Section`s; the groups of a table are its `group`.

<Props of="ListGroup" />

### VirtualList

Use `messages` and `lines={3}` for the same sender, subject and preview as in
`List`. Keep the row link and the read and selection controls separate.

In a three-line `Row`, keep `marks` to one `Chip` or `Text` alongside icons and an avatar. Long labels end with an ellipsis so the title and preview keep their space. The full label stays in the markup. Put additional wording in the preview or details.

For an unbounded list, replace `List` and its `For` with `VirtualList`. Pass the app's flattened rows, including the authorized server page, as `items`, a stable `rowKey`, the row's `lines` (and `marked` for a one-line mark or avatar), and a `restoreKey` that names what the list shows. A row is made in one of two ways, and the type allows one of them. `row={(item, index) => …}` is the recommended way for lists with focus, menus or live data: the row is made once for its `rowKey`, as Solid's `Index` does, and reads `item()` and `index()` as they change, so it keeps its focus and an open menu while rows come or go before it or a fresh response brings new objects with the same keys. `children` with `(item, index)` is the simple way: the row is made from its object and its current place, and made again for a new object or another place. Either makes one `Row`. A repeated `rowKey` shows its first row only and warns while developing. `group(row)` supplies consecutive groups with `{ key, label, count? }`; their heads stick while their rows scroll. Rows that come, go or move above the place someone works on leave it where it was: the focused row in view, else the first row whose top is in view, keeps its distance to the top of the view; when it goes itself, the row after it takes its place. At the list's top nothing is held, so a new row shows up there. A table uses `virtual={{ restoreKey, lines? }}` instead, alongside its existing `group` or `tree`. Rows of two or three lines with a lead part by a subtle line from their text on, as a conversation list does in a pane; inside a `Section` they part by spacing alone, as the rows of a `List` do there. Set `fullDividers` on `VirtualList` to keep the full-width lines and text positions of a `List cut` outside sections.

```tsx
import { query } from "@k2b/stdlib/solid";
import { createMemo, Show } from "solid-js";

const q = query.createInfinite({
  source: () => props.filter,
  // each page says which filter it answers, so the list is named by what it shows
  initial: { source: props.filter, pages: [{ ...props.firstPage, filter: props.filter }] },
  loadPage: async (filter, { cursor, abortSignal }) => ({ ...(await readInvoices({ filter, cursor, signal: abortSignal })), filter }),
  getNextCursor: (page: { nextCursor?: string }) => page.nextCursor, // typed page: TypeScript infers the cursor from here
});
// After a source change the query keeps the pages and the cursor of the old source until the first page of the new
// one arrived, and for good when that page fails. The paged table therefore mounts only for a result of the
// requested filter: a retry of the old continuation would ask the new filter with the old cursor.
const shown = () => q.pages()[0]?.filter;
const current = () => shown() === props.filter;
const rows = createMemo(() => {
  const seen = new Set<string>();
  return current() ? q.pages().flatMap((page) => page.items).filter((row) => !seen.has(row.id) && seen.add(row.id)) : [];
});
// The wait draws three placeholder rows, whatever the old result held. An empty old result keeps its empty state.
const wasEmpty = () => q.pages().every((page) => page.items.length === 0);

const fallback = () => (
  <Show
    when={q.error() && !q.refreshing()}
    fallback={<Table label="Invoices" rows={[]} columns={columns} loading={!wasEmpty()} empty={empty} />}
  >
    <Failed text={t().failed} onRetry={() => void q.refresh()} />
  </Show>
);

<Show when={current()} fallback={fallback()}>
  <Table
    label="Invoices"
    rows={rows()}
    rowKey={(invoice) => invoice.id}
    columns={columns}
    empty={empty}
    virtual={{ restoreKey: `invoices:${shown()}` }}
    paging={q}
  />
</Show>
```

A list uses the same query inside the same `Show`:

```tsx
<Show when={current()} fallback={fallback()}>
  <VirtualList
    label="Invoices"
    items={rows()}
    rowKey={(invoice) => invoice.id}
    restoreKey={`invoices:${shown()}`}
    paging={q}
    row={(invoice) => <Row lines={[invoice().name]} href={`/invoices/${invoice().id}`} />}
  />
</Show>
```

`paging` is `Pick<InfiniteQueryResult<unknown>, "hasMore" | "loadingMore" | "error" | "loadMore">` from `@k2b/stdlib/solid`. The app flattens `q.pages()` into `rows` or `items`, owns deduplication and can update any loaded row. The UI neither stores pages nor owns a cursor. Use `query.createInfinite` for SSR `initial.pages`, cancellation, source changes, coalesced requests and atomic rebuilding on invalidation.

Loading starts 600 px before the end and is checked again after every page, including empty permission-filtered pages. Empty pages yield one animation frame before continuing; after ten in a row, automatic loading stops at the retry row. Retry continues from the query’s current cursor. A new paging query or a replaced row range resets the empty-page stop. The UI keeps three placeholders of the real row shape at the end: `Row`s that hold more than their `lines` name it as `loadingShape`, the shape `Loading` takes, such as `{ lead: "avatar", time: true }` for a person with a time. It shows `Failed` with retry while `error()` is set, and never retries automatically. The failure keeps the status height where its words fit one line beside Retry; in a narrow pane its words wrap, the row grows with them, and below a pane width of 360 px Retry stands under the words, so the whole message stays in view at the end. Retry calls `loadMore()`. After you press Retry, the row keeps focus while the page loads. The first new row outside a closed group takes focus on success. If the page fails again, Retry regains focus. The first row comes into view with the focus only while the end row still stood in view when the page came and the row still shows a frame later; after a scroll away from the end, also one in the moment the page comes, it takes the focus where it is drawn, without scrolling. Rows replaced while the page loads move no focus. A `VirtualList` whose rows the app draws in its own markup, at a fixed height of their own (a screen ported from its mockup), passes that height with its line as `rowHeight` in px and one loading row in the same markup, in skeleton form, as `loadingRow`. `rowHeight` is the fixed height of every slot, not an estimate: the window, a restored place and the end of the list use it, so the list keeps its height when the first row is measured. It is the slot's least height, and the row fills it: where the row's own styles make the rows taller at a width (a port's container query on a narrow screen), the slots take that height in the server's markup already, and nothing moves after hydration. The end draws three loading rows on the rows' edge instead of the generic ones; they are inert, so links or buttons in them take no focus. Leave both out for `Row`s, which take the height of their `lines`. A `Table` with `virtual` and `paging` draws its loading rows as plain text lines. When its rows start with a person (an `Avatar` before the name in the first cell, `avatar` in its `phone` form), `loadingShape={{ lead: "avatar" }}` gives them the face, at its place and size in the cell and in the phone form. Since `error()` belongs to the whole query, a failed refresh can also show this row. Retry may do nothing while the canonical query load is running; the app owns that query and its refresh recovery. Successful pages announce the number of appended rows politely in the inherited locale, except during scroll restoration. The query owns cursor progress validation and aborts its requests when its owner unmounts.

For a timeline with expandable events, use `<VirtualList lines={2} rowHeight="auto" loadingShape={{ lead: "timeline" }} … />` and render each row with `<Digest.Event timeline virtual … />`. The two lines reserve the closed height. The list measures the extra space for each expanded row by its key. Store `open` by event ID and update it in `onOpenChange` to keep the details open across scrolling.

The server draws the rows that start within the first 1,600 px, using each row’s estimated height. A spacer reserves the remaining height. Hydration draws the same rows and placeholders and keeps the visible row elements. A list that opens at the top during client navigation uses the viewport height if it is shorter than 1,600 px. A list restoring a scroll offset or opening at a specific row keeps the full sample to measure row heights. After mounting, only the visible rows, four overscan rows on either side, one focused row and one current group head stay mounted. Native table/treegrid roles and row indices, or list positions and total size, describe the full loaded sequence; unknown totals are `-1`. Arrow keys, Home and End reach recycled rows, and scrolling keeps the focused row mounted.

Reload and back store the scroll offset and loaded row count in session storage under `restoreKey`, and only under it: the key names what the list shows, so derive it from everything that changes the rows, such as the route, a folder's ID and the filter. Take it from the pages the list shows, not from what the app asked for: while a new filter's first page loads, the query still shows the old pages, and the list keeps their name and their place until the new rows come (as in the example, where each page carries its filter). Two lists, or two states of one list, with the same key share one place; the address does not separate them. When the key changes to another value while the list stands, the list keeps its last look under the old key and comes back to the place stored under the new one; a key read again with the same value changes nothing. A list that goes, after Back or a page swap that is still loading, keeps its place under its own key, whatever address is shown by then. They re-request pages sequentially up to the stored count, reserve the needed scroll space, and restore the offset. While the place still waits for its rows, scrolling the list gives it up and the rows still load: the wheel, a touch, the scrollbar, or the row keys (arrows, Page Up and Down, Home, End) on the list's rows. Typing in a field, Space on a button, a menu's keys and an open overlay leave the place. `VirtualList`, a `Table` with `virtual`, and `VirtualTableBody` with their string `rowKey` (stringify numeric IDs), also store the key of the row at the top of the view and how far into it the view stood; they stand at that row again, whatever heights the rows above it get once drawn. Keep `rowKey` free of secrets: apart from it, no row data or credentials are stored. If the dataset shrank, restoration stops at its new end. If a page fails, restoration stops at the loaded range with the retry row in view. Session storage keeps the latest 50 places, as far back as a browser's Back history reaches. Omit `restoreKey` for lists whose rows exist only in the browser, such as the files a visitor added on this page: a reload starts them anew, so a stored place would belong to other rows. Without it the list neither stores nor restores a place.

When the app moves to a row itself, such as a shortcut to the next entry or the focus coming back from an open entry, it asks the list through `ref`, never through the DOM: a row outside the window has no element. `ref={(rows) => (list = rows)}` gives a `RowsHandle`, and `list.reveal(rowKey)` brings the loaded row into view by the least scroll that shows it whole, below a sticky group head, and puts the focus on it: its chevron, link or button, else the row itself. It returns `false` and changes nothing for a key of no loaded row, also one that a later page would bring: it never loads. A reveal that scrolls to a row outside the window gives up a stored place that still waits for its rows, as a scroll of the person does. Call it when the row is in the list's items, also in the same batch or effect that brings the row; the list draws the row and focuses it once the update is done, else in the next frame. A reveal while the list is hidden, such as a phone's list behind an open entry, waits until the list shows; it then takes the focus only if the focus has not gone to a control in view meanwhile. A `Table`, with `virtual` or without, has the same `ref` by its `rowKey`, on the desktop and on the phone.

```tsx
let list: RowsHandle | undefined;
<VirtualList ref={(rows) => (list = rows)} items={items()} rowKey={(item) => item.id} restoreKey={key()} label={label}>
  {(item) => <Row lines={[item.title]} href={item.href} />}
</VirtualList>;
// "j": the next conversation, wherever it stands
const next = (current: string) => list?.reveal(nextKey(current));
```

Browser find-in-page searches only mounted rows. Offer server-side search or filtering for the whole dataset. Printing and exports must read the full dataset rather than the virtualized DOM. `VirtualList` requires fixed row slots: no content that grows beyond the declared lines. `Row` titles inside virtual slots stay on one line and end with “…”; their full text still names the row. `Table virtual` and `VirtualTableBody` measure their drawn rows, so a cell may wrap and a `Table` row may expand.

The browser gate scrolls 10,000 rows through 2,000 controlled frames at five rows per frame. In an 800 px viewport with 40 px rows the hard bound is 31 mounted rows, including overscan, a partial row, focus and a sticky head. Each update creates at most five row renderers and keeps the viewport covered by contiguous indices. Traversal must reach index 9,990 and create at least 9,900 new row renderers. Returning to the start may add at most two DOM elements, 64 total DOM nodes (including Solid markers), and 2 MiB of retained JavaScript heap after collection in Chromium; WebKit pins the DOM count because it exposes no comparable heap API. Page arrival preserves visible boxes in both engines and adds zero CLS in Chromium.

The `virtual-list` jobs in the Nightly workflow run the same scroll over 2,000 real frames per mode and width. Chromium uses 4× CPU throttling; WebKit has no corresponding control. The p95 scroll update including forced layout must fit 16.7 ms, and a miss fails the job. Run it explicitly with `bun test ./packages/ui/test/virtual-list-benchmark.test-fixture.ts` after building UI; choose the engine as for other browser tests. The ordinary gate checks renderer work and memory without a wall-clock performance threshold. These are fixture budgets, not a guarantee for arbitrarily expensive application row renderers.

To open at a row such as today, give its loaded row key as `initialKey` on
`VirtualList` or `VirtualTableBody`, or in the `virtual` options of `Table`.
The row opens below sticky column and group headings, even while the next
page loads. A saved place takes precedence and keeps the original offset,
even for a partly visible row.
Give the same paging object two more functions
for earlier pages. `hasPrevious()` says whether one is available. The list
calls `loadPrevious()` near the top and keeps the first visible row in place.
Resolve after prepending the rows with stable keys. Reject on failure so the
reader can retry. If the first key stays the same, update `hasPrevious()`
to false to signal that the beginning was reached.

<Props of="VirtualList VirtualOptions VirtualPaging RowsHandle" />

### VirtualTableBody

The body of an app's own `<table>` for unbounded rows: a table ported from a mockup keeps its markup, its columns and its stylesheet, and takes only the behaviour from the library. Put `VirtualTableBody` where the table's `<tbody>` stood. It uses the same engine as `VirtualList` and a `Table` with `virtual`. Pass the app's flattened rows as `items`, a stable `rowKey`, the number of `columns`, an `estimate` of each row's height in pixels and a `restoreKey` that names what the table shows. `row={(item, index) => <tr>…</tr>}` makes each row once for its key and returns exactly one `<tr>`. A group's head is an item of its own, so the app flattens heads and rows into `items`.

After mounting, only the rows in view and four on either side stay in the page, plus a focused row however far it was scrolled away. A spacer row before and after them keeps the scroll height. The body marks each row with its place (`data-virtual-index`, `aria-rowindex` after `headRows` head rows, one by default). Set `aria-rowcount` on the table while not every row is loaded. Rows may differ in height: each drawn row is measured, and a row not drawn yet takes its estimate, scaled by how the drawn rows of the same estimate compare to it (by all drawn rows while none of its estimate is drawn). Give each kind of row its own estimate, such as 41 for a group's head and 32 for a row: a phone layout with taller rows and shorter heads then keeps a true scrollbar. A new width measures again. The server and the first client render draw the same rows: those of a first view, as with `VirtualList`, and one spacer for the rest.

The table must lay out its columns fixed, with `table-layout: fixed` and widths on the head's cells (one column may take the rest), and must have no vertical `border-spacing`. The window holds only some rows: columns sized by their content would be sized by the rows in the window, from the first view on the first render to a few rows after it, and would change as the view scrolls. Spacing between rows lies outside the measured heights. Development builds warn when the table does otherwise. A phone layout that draws the rows as blocks is not affected.

Loading more stays with the app. Put its "N more" row, with its retry, in a second `<tbody>` after this one, and append the next page to `items`. Pass the app's continuation as `paging`, as with `VirtualList` (its `createInfinite`, or `hasMore`, `loadingMore`, `error` and `loadMore` of its own): the body then loads the next page as the view nears the loaded end, and a place beyond the server's page after a reload or Back loads the pages up to it again, one at a time; it stops on a failed page, or after ten pages in a row that add no rows. Without `paging`, the body loads nothing itself and stops at the loaded rows. To come back past the server's page then, the app keeps how many rows it held (in the history entry, for example), reads them again after the server's page, and passes `loading` while it does: the body waits with the stored place until they stand.

```tsx
// .records { table-layout: fixed; border-spacing: 0 } and a width on each head cell but one
<table class="records" aria-rowcount={more() ? -1 : rows().length + 1}>
  <thead>…</thead>
  <VirtualTableBody
    items={rows()}
    rowKey={(row) => row.id}
    columns={columns().length}
    estimate={() => 44}
    restoreKey={`records:${shown()}`}
    row={(row) => (
      <tr>
        <For each={columns()}>{(column) => <td>{column.cell(row())}</td>}</For>
      </tr>
    )}
  />
  <Show when={more()}>
    <tbody>
      <tr>
        <td colSpan={columns().length}>{more()}</td>
      </tr>
    </tbody>
  </Show>
</table>
```

<Props of="VirtualTableBody" />

### Row

One entry: one to three lines, a lead, a time, marks and one action; `current`, `unread` and `yours` mark it. `level` sets an entry 1 to 6 levels deep in a flat list, such as the headings of a note, without folding. With `treeLines` on the `List`, lines join each entry to the level above it, as a tree, and end at the last entry of each level. A symbol in the lead takes the data colour of what the row belongs to with `iconColor`, such as a date in its place's green, without the tile of a `mark`. A run or a job leads with the dot of its `state` (failed, waiting, done, running) instead of a tile, named for assistive technology. A task leads with its round `tick`: a click or Space ticks it off without opening the row, and a done task stays in its place, filled and struck through. The tick is not the square box of a selection; a row has one or the other.

In two-line rows with a time or amount and in three-line rows, `action` keeps its own column at every width. Marks of a two-line row stand at the end of its second line, marks of a three-line row at the end of its third, always before the action and never over the text. On the phone, chips as marks of a three-line row stand under its lines, whole. One-line rows and two-line rows without a time keep their action under the text on the phone. The action keeps a 44 px touch target, and so does a symbol at the end of a row, such as its "…" menu. Its area ends at the row's outer edge: at the window's edge for a row across the phone with its 16 px edge, at the content edge of an embedded pane. Beside another control at the end, the area reaches only to the middle of the gap between them: the last symbol is 38 px wide, one between two 36 px. A row read from right to left mirrors all of it. A link in a row's title keeps its whole focus ring, also in a line cut with "…"; a link longer than what is left of its cut line, also after words such as "Von " or beside a second link, is cut with "…" itself. Its words keep the line's baseline whatever their type role, and the line stays one line: a line break in its words folds into a space.

<Props of="Row" />

### NowLine

"Now" between two rows of a list in time order, such as today's tasks and dates: the time at the left and a thin line in the app's colour. It takes no height, so no row moves when it comes, goes or moves on a minute later. Put it where the list's sort key says; `nowIndex(keys, now)` gives the index of the first row after now.

<Props of="NowLine" />

### Pending

Use `Pending` before a list for work that needs attention. Each item
describes one kind of work. Keep it in the scrolling content of the same
pane as the table. The section scrolls away while the column titles and
the current group stay visible. A virtual table can follow this section.
Keep a single scroll container so the visible window and sticky headings
use the same offset.

```tsx
<Pending
  title="Coming up"
  items={[
    { label: "Confirm deliveries", count: 3, href: "/deliveries" },
    { label: "Reorder tape", detail: "Warehouse", href: "/supplies" },
    { label: "Review offers", count: 2, due: { label: "Tomorrow" }, href: "/offers" },
  ]}
/>
```

With three or more items and at least 760 px of section width, the items
flow down two columns. A shorter list or narrower section uses one.
Omit `count` for a hint. Its label starts next to the mark. When space
runs out, the detail yields first. An empty array renders no section or gap.

<Props of="Pending PendingItem" />

### Table

**Moving from `DataTable`**

Keep the rows and their stable IDs. Import `Table` from `@k2b/ui/v2`.
Start with the same small set of rows on the server and in the browser.

- Replace `ariaLabel` with `label` and `getRowId` with `rowKey`. A column's
  `header` becomes its text `title`. Move the value and formatting into
  `cell(row)`. Use `align: "end"` for amounts.
- Replace `onRowClick` with `open(row)`. Return `{ href }` for a destination
  so a person can open it in a new tab. Use `current` for the ID of the
  open row and `select` for checkboxes. Keep those two states independent.
- Move search and filters into `FilterBar`. Use `tableOrder` with the same
  query for column sorting. Keep the confirmed order in the URL when the
  list supports reload and Back. See [Orders](/en/ui/v2/recipe/filtered-table).
- Replace `hasMore`, `loadingMore` and `onLoadMore` on the table with the
  query's `paging` object. Add `virtual` for a long list and `phone(row)`
  for its compact form. [Articles](/en/ui/v2/recipe/article-table) shows
  how to share the selection with tiles and keep the same article in view.

**Personal columns**

Use an array of columns for a simple table. To let people choose columns and resize adjacent pairs, pass one layout to both `ColumnMenu` and `Table`. Define only the columns the person may read. Give each a stable, unique ID. Changing the order or removing a column then leaves other widths with the correct fields.

```tsx
// Server
const initial = readTableLayout(request.headers.get("cookie"), "stock-items");

// Pass only initial to the island. Render the same component on the server and in the browser.
function Stock(props: { initial?: TableLayoutValue; items: readonly Item[] }) {
  const layout = createTableLayout<Item>({
    key: "stock-items",
    initial: props.initial,
    columns: [
      { id: "name", title: "Article", cell: row => row.name, width: { min: 180, default: 300 }, rest: true, hideable: false },
      { id: "place", title: "Location", cell: row => row.place, width: { min: 120, default: 180 }, from: 820 },
      { id: "status", title: "Status", cell: row => row.status, width: { min: 100, default: 140 }, hideable: false },
    ],
  });
  return (
    <Pane label="Stock" status={<Bar end={<ColumnMenu layout={layout} />} />}>
      <Table label="Articles" columns={layout} rows={props.items} rowKey={row => row.id} />
    </Pane>
  );
}
```

- `hideable: false` keeps a column visible. `from` follows the width of the table's container. An explicit choice overrides that threshold. The menu keeps at least one column visible and offers a way back to a hidden sort field. With `phone`, a personal layout switches to phone rows below 660 CSS pixels.
- The table fills its container. Use `rest: true` on a flexible column to take spare room. Columns without a declared width share that room and keep at least 44 px each. Automatic widths shrink to their minima before saved preferences do. The preferences return when the pane grows. If the minima exceed the available width, the table scrolls horizontally.
- Each grip exchanges width between its two visible, resizable neighbors. Dragging previews the change. Release to keep it or press Escape to cancel. Both widths now take priority over automatic columns, even if one matches its declared default. Arrow keys move 8 px, or 64 px with Shift. Home and End reach the limits. Enter or a double click restores automatic sizing for the pair. On touch screens each grip spans 42 × 46 px from the first press.
- Without a key, choices last for this instance. For account settings, pass `value: () => savedLayout()` and `onChange: setSavedLayout` instead of `key` and `initial`. The app owns persistence and recovery in this mode.
- For browser preferences, `readTableLayout` reads one entry from `k2_table_layouts`. Keys and column IDs use 1–64 letters from A to Z, digits, underscores or hyphens. The cookie holds only deviations in `widths`, `hidden` and `shown`, with up to 64 changed IDs per table and 2,048 encoded bytes across all tables. A stored width respects the declared minimum and may be at most 7,680 CSS pixels. A failed write keeps the local change. The menu shows a retry. Custom controls can use `layout.unsaved()`, `layout.retry()` and `layout.reset()`.

Replace `Table persist` with `columns={layout}`. Existing positional table widths are ignored because the app's column order can change. Pane widths continue to use [`Pane.Split persist`](/en/ui/v2/frame#keep-dragged-widths-on-reload).

**Editing**

Give each editable column a stable `id` and an `editor`. Provide `rowKey` on the table. The table keeps one draft by row and column ID. A row link keeps its own target. Double-click a value, press the pencil, or focus the edit button and press Enter or F2. On the phone, use the row's pencil and choose a field.

```tsx
const columns = [
  { id: "name", title: "Order", cell: row => row.name },
  {
    id: "gross", title: "Gross", align: "end", cell: row => money(row.grossCents),
    editor: {
      input: "number", scale: 2, unit: "€", value: row => row.grossCents,
      readOnlyReason: row => row.imported ? "Imported amount" : undefined,
      validate: value => value <= 0 ? "Enter a positive amount." : undefined,
      save: (row, value, { signal }) => updateGross(row.id, row.revision, value, signal),
    },
  },
  { id: "net", title: "Net", align: "end", cell: row => money(row.netCents),
    readOnlyReason: "Calculated from the gross amount." },
] satisfies Column<Order>[];

<Table label="Orders" rows={orders()} rowKey={row => row.id} columns={columns}
  readOnlyReason={row => row.final ? "Order complete" : undefined} />
```

- A `TableEditor<T>` takes `input`, `value(row)`, and `save(row, value, { signal })`. Optional `validate(value, row)` returns a message or `undefined`. Use `"text"` for text and Shift+Enter for another line. A `"select"` takes `options` and stores the option's string value.
- A `"number"` accepts the locale's decimal separator without grouping and passes a finite number. For exact amounts, set `scale` to an integer from 0 to 100. With `scale: 2`, entering `12,34` in German supplies `1234` cents to both `validate` and `save`. Return cents from `value` too. A scaled value must be a safe integer. The editor rejects excess decimal places and amounts outside that range before calling either callback. An invalid stored amount stays locked.
- For an optional number, set `nullable: true`. All three callbacks then use `number | null`. A blank field means `null`, and zero remains a value. A `"date"` stores a calendar day as `YYYY-MM-DD`. With `clearable: true`, clearing the date sets the draft to `""`. Saving passes that empty string to the application.
- Use Enter to save and Escape to discard. With the calendar or list open, Enter chooses a value and Escape closes the popup first. Tab and Shift+Tab move to the next permitted field after a successful save. Trying to leave a changed draft offers Save and Discard. Changing the scroll position or folding a group preserves the draft.
- Supply plain, cloneable row data. The save callback gets a snapshot from when editing started. Check permissions, input and revision on the server. Update the row with the confirmed response before resolving. Recalculate dependent fields, totals and order there. If a change moves the row out of the results, let the person know.
- Return `void` on success. A `TableSaveResult` with `{ kind, message }` keeps the draft. Use `invalid` for a value to correct, `retry` only when repeating the write is safe, `conflict` for a changed revision and `blocked` for a loss of write access. On conflict, supply the latest row so the table can show its value beside the draft.
- A rejected promise or an aborted request leaves the outcome unknown. The server may already have saved the value. Read the row again and replace the old object before allowing another write. The table keeps that object locked even if a local filter hides it and later brings it back.
- Explain a locked row once with `Table.readOnlyReason(row)`, a single locked cell with `editor.readOnlyReason(row)` and a computed column with the column's `readOnlyReason` string. Return `undefined` to allow edits. A blank reason still locks the field and shows the localized read-only label. The row keeps its lock and its link even when no column has an editor.
- Keep a readable field's ID when its editor goes away. Remove unreadable fields from the schema and data on the server. Removing the active row or column cancels a pending save and clears the draft.

**Selection and sorting**

Share one `createCollectionSelection({ ids, isDisabled, scope })` across a table
and its tiles. Pass `[...selection.selected()]` and `selection.replace` to the
view. Its header selects loaded, eligible rows. With no scope, leaving the
loaded list drops an ID. For server results, supply `scope: () => ({ key, total })`
for the confirmed set of selectable rows. Change the key when the search,
filters, permissions or membership change. Keep it across pages and sorting.

Use `selection.count()` in `SelectionBar`. Only offer its `all` action if the
server supports it. Bind `selected` to `selection.allResultsSelected()` and
`onSelect` to `selection.selectAllResults`. The selection then includes later
pages. Deselecting one row records an exception. `selection.value()` returns
`{ kind: "ids", ids }` or `{ kind: "all", scope, except }`. Check the result
and permissions again on the server before applying the action. Filters and
views remain available until an action starts. `selection.clear()` clears
the entire selection.

For a list query, create `const order = tableOrder({ query, state, href, onChange })` once.
Give a column `sort: order.by("amount")`. The current direction and the next link
both follow the query, even when columns move or disappear. The first direction
declared for a field is its opening direction. A fixed direction has no further
action once active. Omit `href` and supply `onChange(next)` to sort in place.

Column headings stay visible while the table scrolls in a pane. Sorting
the same rows in place keeps the vertical scroll position. Supply a
stable `rowKey` if a response replaces row objects. Use `sticky` to pin
the first column during horizontal scrolling.

When the server sorts a list, keep the same table and its readable rows
on screen. Pass the displayed state to `tableOrder` and supply
`pending: () => request()?.sort` for the requested order. For a manual
target, set `columns[].sort.pending` to `"ascending"` or `"descending"`.
The pressed arrow pulses after 200 ms. With reduced motion it changes
colour once. The column's `aria-sort` still describes the displayed rows.
A second press reverses the requested direction.

Apply only the latest response. Update the rows, displayed order and URL
together. Clear the request on failure and offer a retry. Reserve
`Table loading` for the first load or a change of result set. Discard old
rows as soon as the scope or read permissions change.

For a date column, set `filter: "issued"` to the name of a `field.dateRange`
and pass `filters={tableFilters({ query, state, onChange })}` to the table.
The filter button beside the title opens the same [period panel](/en/ui/v2/filter-sort-group)
as the filter bar. The title still sorts. Keep the field in the bar so it
remains available when the column is hidden or the table shows phone rows.

For manual sorting, set `columns[].sort` to a link or an action. Each sortable heading shows a
sort icon. Set `sort={{ column: 1, direction: "ascending" }}` for the
second column. The table exposes the current direction through `aria-sort`
and a directional arrow. When a column width can change, hovering anywhere
in the header reveals the grips. Dragging stops when the column or its
adjacent resizable column reaches its limit. Grips support keyboard focus and
resizing. A drag leaves sorting unchanged.

Columns of like things: fixed widths, cut text, dropped columns and two-line rows on the phone; a text column with `wrap`, such as a note, breaks between words onto as many lines as it needs and is never cut (only a word wider than the column breaks inside it), and the row grows with it while its other cells keep their first line; without a `rest` column, the first column with `wrap` takes the rest of the row, so its text needs few lines, and its `width` is its least; the last column takes the rest of the row, or the one marked `rest` (the name, with a quiet "Geändert" after it at its width); a column of states takes `Chip status quiet`, a dot and a word. OK is the normal state: a quiet `ok` has a grey dot and its word in normal ink; a chip with its ground keeps a green dot, and an unread row keeps its green mark. `warn` and `bad` draw attention with amber or red dots and words. Other quiet states are `neutral` (a grey dot: "Online", "Entwurf"), `open` (a hollow ring: "Öffnet Sa. um 10:00") or `running` (a turning blue ring that stands still for less motion: "Läuft"). Every state keeps its word. Rows part with a quiet line, the head with a clear one; the open row takes the tint of its app (`color`), a chosen row the blue of a selection. One column may show each row's data over time as [`Ticks`](/en/ui/v2/content). A resizable column has its grip on the edge facing the column that takes the remaining space. Drag that edge or use the arrow keys to move it. Fixed columns have no grip. On touch screens the grips stay visible and offer a 42 × 46 px target from the first press.

A short table whose cells say what they are, such as the positions of an order, can leave out its column heads with `head={false}`. The first row then starts the table with no line over it, placeholders stand in the rows' place while they load, and the phone folds the rows as usual. The column names stay in the table as column headers for assistive technology. Without a head nothing sorts, sizes or selects all rows: a sortable column shows no control, a column keeps its `width` without a grip, and `select` keeps only the boxes of the rows. A table people sort or select in keeps its head.

In a grid or a table with column widths, a long row link or a `Text href` in a single-line cell keeps its ellipsis and shows its full keyboard focus ring. Hovering over a row preserves the tint of the current entry and the selection.

A cell with `{ lines: [first, second] }` makes data rows 52 px high, including tables with `select`. Text starts at the top with 8 px above it; the selection checkbox stays vertically centred.

In a small table, a group's head stands as a `ListGroup` does: the clear line and 16 px of air above it, 6 px under its words, the row's type in 600, and no line under it; the first group has 12 px and no line, because the column heads already part it. The phone form of the table draws its group heads the same way. A large table (with `select` or `sticky`) keeps its 36 px group row on the surface, and a virtual table keeps a fixed 36 px head, because its window counts that height. Neither draws a line between a group heading and its first row, including on the phone.

Group adjacent rows with the same `key`. The table and `Tiles` keep one header
when a page continues that group. Return the formatted count for the entire
group in `count` and an additional figure in `meta`. A text `head` toggles its
rows. A link returned by `head` navigates independently of the adjacent
disclosure button. Supply `collapsed` and `onCollapsedChange` to share folds
across views. Use the same `paging` source for both views.

On phones and in `Tiles`, the group heading is a list item. It can contain a
toggle, a link and an action. A virtual phone list counts headings and open
details when it announces each item's position. The group's own count still
refers to records, including those on later pages.

If a page starts with more items from a closed group, Retry keeps that group
closed and focuses the first new item outside it. If all the new items belong
to closed groups, focus goes to the last group’s toggle. Focus moves as soon
as that page arrives, even if the table starts fetching the next one.
Moving focus elsewhere while the page loads cancels this handoff.

Place a summary before a virtual table as a sibling inside the same `Pane`.
It scrolls away with the page. The column headings stay at the top and the
active group stays immediately below them. With `head={false}`, the group
sticks to the top edge. A virtual table alone in the pane scrolls itself.

The next group pushes the current title, count, and action out together.
When you scroll back, the previous group returns with its rows. Tab reveals
the group that owns the focused action. Arrow keys and the cell editor leave
the column titles and group name visible above the row.

`group(row)` can return an `action` alongside `key`, `head`, `meta` and `count`. It appears as one quiet text action after the group name and figures, with the same small control size on the table and phone list. Give it a meaningful `label` and an `href` or `onClick`.

<Props of="Table Column ColumnMenu" />

With `virtual`, cells are made only for mounted rows. Declare `virtual.lines: 2` for two-line cells; the virtual phone form uses uniform 56 px two-line rows, including marks, and retains its selection and open actions. `paging` takes the same query result slice as `VirtualList`. Existing small tables keep their ordinary rendering. Selection covers loaded rows only; selecting all loaded rows shows a mixed header checkbox while another page exists. Pressing the header again clears those selected rows.

`expand` lets a row unfold in place: `content(row)` stands under the open row, across the whole row, as high as it is. A new object for the open row (a refetch) makes its details again, as it does its cells, and so resets their own state: a text typed into a field in them, an open menu, a scroll offset. Keep such state in the app, by the row's key, when it must outlive a refetch. A focus in the old details goes to the row: its chevron, else its own link or button (`open`), else the row itself. The table needs a `rowKey`; a table with `tree` unfolds into its children instead. A chevron at the start of the first cell opens and closes the row; on the phone it stands at the row's end and points down. A row that opens no page of its own (`open`) also unfolds on a press anywhere on it, except a press that ends a selection of its words; a row that opens a page keeps its press for that page. One row is open at a time, and Escape in the row or in its details folds it and gives the focus back to the chevron. When the open row stays but loses its details, or the table loses `expand` or becomes a `tree`, a focus in them goes to the row of the same key. The row keeps its place on the screen and the rows above it do not move, also when details close or shrink at the end of the list. The details are made only while their row is open; in a `virtual` or `paging` table they count as one more entry of their measured height, so a table of 10,000 rows still makes only the rows in view, and the open row stays open while the next pages load. The chevron says `aria-expanded` and, while open, names the details with `aria-controls`; the details are a region named like the chevron ("Details zu Eichenbohle 40 mm"), after the row's name as it stands rendered in its first line, also when the cell is markup. `Facts`, a `Notice` or a `Section` in the details stand on the row's text edge. `when(row)` leaves out the chevron of rows without details. Pass the open row's key as `open` with `onOpenChange` to keep it in the address, so reload and back show it again; without `open` the table keeps it itself.

<Props of="TableExpand" />

### Trees

Places in levels: a `Nav` group's `tree` (each place a `NavTreeNode`) and a table's `tree` (rows whose children stand under them). Both are one Tab stop with the keys of the tree pattern; on the phone a table shows its top level. The table itself takes the focus too and hands it on to its stop row, so `table.focus()` in a script and a test that presses keys on the table (`getByRole("treegrid").press("ArrowDown")`) reach the rows; a press of the mouse or a finger outside the rows, such as on a column head, hands the focus on without scrolling, so the place being read stays.

<Props of="NavTree NavTreeNode TableTree" />

`Table tree` uses the same virtualizer when given `virtual`. Paging alone loads endlessly while keeping all loaded rows mounted. Top-level pages use the same `paging={q}` and app-owned `rows` as other tables. A branch uses `tree.more(row)` and `tree.loadMore(row, { signal })`; append its children to the authoritative tree. Each branch page must add rows or end its level: it has no cursor to prove progress, and a page that does neither shows the retry state. Only tails inside the viewport or its 600 px prefetch range load. Failed tails require retry. Give `virtual.restoreKey` to restore paged ranges on return. Tree expansion stays app-owned, so restore expanded keys through the route or `tree.expanded` when they must survive a reload.

### StatusRow

`href` and `onNavigate` link the lead with a quiet “›”; with `status` the lead stays plain. Each fact may also supply `href` and `onNavigate` for its number, named by the complete fact. A fact that wraps out of sight leaves the tab order after mount. State words stay plain. Omit links for targets already visible here, and link each thing only once.

Above the rows: the one statement, key figures and filters. When a table follows directly, its column head joins this block: no line above the column labels, one clear line below them. When the table becomes a phone list without column labels, the status row keeps that closing line. While rows are selected, a `SelectionBar` floats above the rows and the row's views and filters rest; the status row carries the selection itself only while a save bar holds the bottom. Every floating bar (this one, the save bar, an `ActionBar` and an app's own floating toolbar with `k2-floatbar`) is the page's primary blue with white words, in every app and in light and dark; an app whose toolbar is always part of its page, such as an editor's formatting pill, adds `k2-floatbar-plain` to it for the page's surface, line, shadow and words. On every floating bar the room from its edge to the surface of its buttons is the same above, below and at both ends (at the start only where a button leads; a count keeps its text edge), and no group at an end adds room of its own. Deeds without room go whole into a "…" menu from the end, the way out stays at the end. Its `status`
(`ok`, `warn`, `bad`) puts the sign of the state before the statement in its colour, such as a check where all
sources are up to date; the statement says it in words. In a row narrower than 600 px (the phone, a list beside its
detail) the statement comes first: it stands whole where the row holds it, and the key figures take only what it leaves,
in the row's one line, whole; the row keeps its 52 px. Only a statement longer than the row is cut, with "…". Put what
must stay in the statement itself. A trend at the end (a `Spark`)
gives way before a word of the statement is cut for it. An exception
belongs to the statement as a tinted chip in `marks`, such as `<Chip status="bad">1 ohne Zugriff</Chip>`; it stays on
the phone. A search among the filters stands as its symbol in a row narrower than 600 px and opens over the row when
tapped, so the lead keeps its words. In a narrow row the figures fold first, then the lead is cut; the chips give way last, whole, where about a
word of the lead would no longer fit. A chip that must never leave belongs in the lead itself. Put only chips there, no
buttons: a chip that gave way is out of sight but still in the page. `missing() > 0 && <Chip …/>` is fine; `false`
draws nothing, so nothing moves when the exception comes or goes.

<Props of="StatusRow" />

### Pane.Split

The list beside the open entry; `Pane detail` holds the entry and leaves on the phone.

<Props of="Pane.Split Pane" />

### Empty · Loading · Failed

The states, in the place of the rows; their rules are in [States and notices](/en/ui/v2/states-and-notices).
As a `Table` reloads, each phone row reserves space for its avatar or picture, time, and marks. With `select`, a placeholder for the checkbox replaces the avatar and sits beside a product picture. Extra loading rows repeat the last row's shape. Before any data arrives the table reserves two text lines and, when applicable, the checkbox.

<Props of="Empty Loading Failed" />

## Not in v2 yet

Reorder by dragging. Until it ships, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Open an entry by `href`; add `onNavigate` to open it in place. Give every wide table a `phone(row)`.
- Put the count in the `StatusRow`'s `lead`, which stands whole where the row holds it (only a lead longer than the row is cut, with "…", so keep it to the count and its word), and each key figure in its own `facts` entry, so it stands whole or gives way whole; an exception goes in a tinted chip in its `marks`. Below 600 px of row the chips never cut the lead: those without room beside it take a line under it, and the row grows by that line. A key figure is one the rows do not show, such as a sum over 24 hours. Core's browser tests catch a cut lead with `cutStatusWords`.
- Show a row's state at the row: a slot without a value says "Missing" in its warn or bad tone, a tool that is off says a quiet "Off", the default entry carries its mark after its name ("Standard · integriert").
- Keep row text short; long text is cut with "…".

### Don't

- Repeat the rows above them: no summary such as "4 of 4 classes assigned · Off: Live dictation, Decision" or a count of each state, and no group head over one row with the same name ("Standard" over the row "Standard"); keep one list and mark that row. Core's browser tests catch an echo group with `echoGroups` from `packages/core/src/pages/admin/head-rule.test-fixture.ts`.
- Draw your own lines between rows or around a table, or end a pane with a line: the last section and a bar that ends a pane draw none, and a group that opens and closes is a `Section` with `open` and `onOpenChange`, not a `Bar` with a text button. Core's browser tests catch a line under the last part with `trailingLines`.
- Open entries with `onClick` when they have an address, or put `Failed` beside rows that stay; a `Notice` with a retry says that a refresh or the next page failed.
- Shrink columns on the phone; `drop` them.

## Next

[Actions and menus](/en/ui/v2/actions-and-menus)

A linked status lead shortens its words with an ellipsis before its quiet chevron. Its full statement remains available on hover and to screen readers; the filters and the row keep their size.
