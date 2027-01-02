---
thumbnail: table
---

# Lists and tables

Many things of one kind. Use a `List` when each entry reads as a line of text, a `Table` when people compare values across rows. Both open an entry by its address.

The title of a `Row` with `href` or `onOpen` is underlined while the pointer is where a press opens the row, and with keyboard focus. At rest it has no line, also on a touch screen, because the whole row is the target. With forced colours the line always shows. Completed tasks stay struck through. The first column of a `Table` is the name of the row, slightly bolder than the other cells, also where the rows open nothing. The table sets that weight itself, so do not wrap the name in strong text. With `open`, the name is underlined only while the pointer is where a click opens the row. A separate button in the row has its own feedback. If only one value leads somewhere, use [`Text href`](/en/ui/v2/content/text) on that value and leave the row itself without a destination.

Each line shares one text baseline across its cells and end; icons centre on the text, and lead marks stay centred beside multi-line cells. In a table, the lead cell's words centre on its mark and line up with the neighbouring columns, with or without selection. Keep a row to at most two type styles (font, size, weight). Only a row of a table may have three, and the table sets them: the name in weight 500, a quiet second line in 12 px, and every other cell in 13 px and weight 400. Colour carries quiet and state inside them, and an accent is colour OR weight, never both. Numbers in a table's cells and at a row's end use tabular figures, a title or a sentence does not. Codes such as `B-05-1` use the row font; units keep its size, only quiet. Reserve monospace for a `Facts` value read or copied sign by sign. Give names and codes room, wrap at word boundaries or hide a lesser column on narrow widths; never cut them mid-word.

Quiet status chips inherit the row's weight, including warning and failure states in `Row states`. Their colour and mark carry the state, so they add no type style.

## One look for every table

A table looks the same with groups, with selection, as a long list, with personal columns and on the phone. The column head and every group head are 36 px high. The column head stands on grey, a group head on a lighter grey with a line under it, its name in regular weight. The head of the current group stays under the column head while people scroll. One line separates rows and columns, and it is equally strong on every ground. The row under the pointer gets one step stronger as a whole. A chosen row stays blue and the open row keeps the colour of the app.

A table for touch selection has a column head of 50 px and rows of 68 px. A table inside a card has a small head and no lines.

## A table to compare

Open invoices with a search above them. Each row opens its invoice and has one action. Switch the state: empty, loading and failed stand where the rows would stand, and nothing above them moves.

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

## Touch selection and details

Tap a row to select it. Tap the round arrow to inspect the person. Close the dialog to return to the same arrow. The list keeps its position and selection. Use Space on the checkbox or Enter on the arrow with a keyboard.

<Example recipe="touch-list" height="640" default="Team" />

Choose `Workspace touch` for the whole task, including landscape with a keyboard. Pass `touch={{ menu, back }}` to place navigation at the lower left and `primary` for the current action at the lower right. The workspace adjusts to the visible keyboard area. The app supplies the destinations.

Shortcut hints stay hidden even with a trackpad. Escape still clears the selection after closing any open menu or dialog.

Choose `select.mode="row"` separately on each `Row` or `Table`. Put the detail button in `Row.end` or `Table.rowAction`. In this mode the table uses the row for selection and ignores `open`. Use a regular list for rows with two actions. A listbox option cannot contain another interactive control.

For long tables, supply `rowKey` and `virtual`. Give the table and pane different `scrollKey` values when restoring history. Clear selections that leave the active result set or lose access. Try [a virtual table](/en/ui/pwa?component=table) and the [returns workflow](/en/ui/pwa/examples?flow=returns).

## Folders as a tree

Files with its folder tree: the sidebar's `Nav` group takes a `tree`, the table takes `tree` for rows in levels. The open folder comes from the address, so the way to it stands open on the server's page. The arrow, or Right and Left, folds a folder without opening it; a press on its name opens it. Load only what opens: a folder loads its children the first time it opens (`load`). A paged level loads as its end approaches, with placeholder rows while waiting and `Failed` with retry if loading fails.

<Example recipe="tree" height="560" />

## A list the keyboard walks

A category picker: the categories stand in levels in a `List` with `selection` and `onExpandedChange`. The Tab key enters the list once, on the chosen category. The arrows move the choice; a row's arrow or → opens a level, ← closes it or goes back to the level above. The chosen category shows beside the list with the picker's one action. The open levels and the choice belong to the app; keep them in the address, so reload and back show them again.

<Example recipe="list-keys" height="560" default="Chosen" />

## A row that unfolds

Articles with their stock: a row unfolds in place and shows its stock per warehouse under it, without leaving the table. One row is open at a time; the row and the rows above it stay where they are. Switch the state: no row open, or the last row open.

<Example recipe="table-expand" height="560" default="Open" />

## A table without its head

The four items in a quote show quantities with their units and a calculated total. `head={false}` keeps the column names for assistive technology and starts the section with its first item. The loading state reserves the same rows.

<Example recipe="table-without-head" height="440" default="Line items" />

## Signs before a word

A column with `icon` leads its words with a small sign: the way of each payment, or a state. The column is asked for each row and answers with a Tabler icon name or nothing. Every row of the column keeps the sign's place, so all words start on one line, and the head starts where the signs stand. The place takes 22 px of the column, so include them in its `width`. The sign is quiet and takes the tone of the first word, such as a toned `Text`. The row's link, and a link or text button that is all a cell shows, include the sign in their area. A screen reader hears the word alone, so the word says what the sign shows.

Not every state needs a sign, only one that helps to find the row. In the phone form the app draws the lines, so it gives the sign there with `Text icon`, where a row without one leaves no gap.

`Select` options show the same sign with their `icon`. `Choice` and the filters of a list query show words only.

<Example recipe="table-signs" height="440" default="Payments" />

## List or table?

### List

- Each entry reads as one thing: a message, a source, a task.
- One to three lines per entry, a time, a few marks.
- A detail opens beside it (`Pane.Split`).

### Table

When a table scrolls within a column, give its own viewport a unique history key, for example
`<Table scrollKey="orders-rows" … />`. Keep the surrounding `Pane` and the phone stack
(`Pane.Split`) on separate keys. The page can then restore each region on Back and Forward. Under
the search of its list, a table scrolls with the pane, so there `Pane.scrollKey` keeps the place.

Give a table `rowKey={(row) => row.id}` for quiet refreshes. Matching keys keep their mounted rows, selection and the table's row-opening control when a fresh response supplies new row objects. Reordering moves the existing rows, adding a key mounts one row, and removing a key unmounts it. This applies to the desktop table, its `phone` form and mounted virtual rows. Virtualization still recycles rows outside the window unless they hold focus. Without `rowKey`, replacing row objects remounts their rows.

Cell and `phone` callbacks receive the app's current row object, preserving object identity for `===`, `Set` and `indexOf`. Replacing a row object rerenders that row's callback contents; retaining the same object skips that refresh work. The row-opening control keeps focus, but focus and open menus inside app-owned callback contents can be lost when those contents rebuild. Keep a context menu outside the callbacks when it must survive a refresh.

An input of your own inside a cell is removed, with its focus, whenever the table renders that cell again. What the person typed is lost, and an input that saves on blur can store a half-typed value: Chrome sends the blur as the input leaves the page. Three things render a cell again:

1. The cell callback reads a signal that changes, such as the whole list for a lookup by id.
2. The app passes a `columns` array with new column objects. Every cell renders again.
3. A row arrives as a new object. The cells of that row render again.

For one value per cell use the column's `editor`, which keeps the draft itself. For an input of your own, pass the ids as rows and build the columns once. The cell callback reads only whether the input is shown. The input reads its value itself, once, and keeps it as a draft:

```tsx typecheck
import { Button, type Column, Input, Table } from "@k2b/ui/v2";
import { createMemo, createSelector, createSignal } from "solid-js";

type Article = { id: string; name: string; price: string };

export function Prices(props: { articles: readonly Article[]; save: (id: string, price: string) => void }) {
  const byId = createMemo(() => new Map(props.articles.map((article) => [article.id, article])));
  const [editing, setEditing] = createSignal<string>();
  const isEditing = createSelector(editing);

  const PriceInput = (input: { id: string }) => {
    // Read once: a refresh does not overwrite what the person types.
    const [draft, setDraft] = createSignal(byId().get(input.id)?.price ?? "");
    const save = () => {
      props.save(input.id, draft());
      setEditing(undefined);
    };
    return (
      <span onFocusOut={save}>
        <Input ref={(field) => queueMicrotask(() => field.focus())} label="Price" value={draft()} onInput={setDraft} />
      </span>
    );
  };

  const columns: Column<string>[] = [
    { title: "Article", cell: (id) => byId().get(id)?.name },
    {
      title: "Price",
      cell: (id) => (isEditing(id) ? <PriceInput id={id} /> : <Button onClick={() => setEditing(id)}>{byId().get(id)?.price}</Button>),
    },
  ];
  return <Table label="Prices" rows={props.articles.map((article) => article.id)} rowKey={(id) => id} columns={columns} />;
}
```

Development builds warn once for each table and column when a render replaces the input a person is in.

Use unique row keys. If a response repeats a key, the first row wins; development builds warn once per table. Group headings also keep their mounted action and its focus across refreshes with matching group keys, while their content updates.

Use `rowAction` for a shortcut such as an article preview. Give each button a label that identifies the row. Screen readers also announce the localized column heading “Actions”. The same action works in the phone row and as `action` on a media tile. Keep the main destination in `open`. For open and delete in one row, pass a list with one function each: both stand side by side in one cell, blue for what opens and red with `danger`, and show while the pointer or the focus is in the row. A touch screen keeps them in sight, without a box when someone taps them, and the phone row leaves out the link it already is. A phone row keeps its picture beside the selection box, so a press on the picture still opens the article.

- People compare values down a column: amounts, dates, states.
- They sort by a column, select many rows or group them.
- On the phone it becomes two-line rows (`phone`). A table with `phone` takes those rows in any pane narrower than 480 px or than its columns' declared widths (with the rows' "…"), so it never scrolls sideways and cuts its last columns. A width that a person gave a column does not count, so a drag never turns the table into rows in the middle of the move; a large table (`select`, `sticky`) keeps scrolling sideways.

`Chip amount="in"` shows text on the surface, `amount="out"` secondary text on n100; both keep a control border and a direction arrow outside tables. Supply the sign in the text. An app can set `--k2-amount-in` and `--k2-amount-out` on its scope to readable text colours; the badge derives a 10% tint from that ink on its neutral ground. Without those tokens the neutral colours stay. Supply theme-specific inks that keep at least 4.5:1 on the tint and surface; for example teal `#0f766e` in light / `#5eead4` in dark and violet `#6d28d9` / `#c4b5fd`.

`variant="mark"` keeps only the arrow in a circle and the number, with a transparent outer ground. Both variants can stand in a table or list row and inherit the row's type, so the state adds no type style. In a table cell and in the table's phone form, both are drawn alike: a 14 px arrow without circle, 6 px and the figure in the direction's colour, without ground or border, so figures end on the edge of the column's other numbers. In a list, the mark at a row's end or time keeps the badge's end padding, so money in and out ends on one edge. The arrow's accessible name says “incoming” or “outgoing” (German: “eingehend” or “ausgehend”) in the inherited locale.

```tsx
<Chip amount="in">+ €1,250.00</Chip>
<Chip amount="out" variant="mark">− €532.30</Chip>
```

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### List

Use a `List` for things people read and open: messages, tasks, files. Put one [`Row`](/en/ui/v2/lists-and-tables/row) per entry inside and give the list a `label`.

- To compare values down a column, use a [`Table`](/en/ui/v2/lists-and-tables/table).
- When the number of entries has no limit, use a [`VirtualList`](/en/ui/v2/lists-and-tables/virtual-list).
- To split one list into parts, such as open and done, put a `ListGroup` with a `label` and a `count` between the rows. Its head looks like the one of a group in a [`Table`](/en/ui/v2/lists-and-tables/table): 36 px high on light grey, with a line under it. Parts with their own title and actions are [`Section`](/en/ui/v2/record-and-detail/section)s, and the days of a history come from [`Digest`](/en/ui/v2/identity#digest-activity).

The list draws the lines between its rows. Never add your own. The open row and a chosen row stand on their tint alone, without a line above or below.

#### Details

- **Inside other content.** A list normally runs to the edges of its pane. Set `flush` when it stands in a column that already has padding, such as a setting or a dialog. Directly in a [`Section`](/en/ui/v2/record-and-detail/section), its rows then stand in line with the title of the section.
- **Long titles.** The title of a one- or two-line row wraps. Set `cut` to keep every line on one line, for example for file names.
- **Messages.** With `messages`, give each row an `href`, `lines={[sender, subject, preview]}`, `unread` and `message={{ state, detail, toggle }}`. `state` is the read state in words, `detail` adds context such as the sender's address, and `toggle` marks the message as read without opening it.
- **Selection.** `select` on a row shows a checkbox. Pass `active` while anything is selected, so every row shows its box. When `onChange` reports `range: true`, select all rows from the last one changed without Shift up to this one. Show the count and the actions in a [`SelectionBar`](/en/ui/v2/actions-and-menus/selection-bar).
- **Rows that cannot be selected.** Give the reason in `select.unavailable`. The row still opens. Your code has to skip it in a range and remove its key if it was already selected.
- **Dragging.** `drag` lets people drag a row onto a place in the sidebar that has `drop: navDrop({ accepts, onDrop })`. It does not work on touch screens, so offer the same move in the row's menu.
- **Removed rows.** When the focused row disappears, the focus moves to the next row, or to the previous one. Do not move it yourself.

**Keyboard lists.** Normally each link in a list is a stop of the Tab key. With `keys`, `onExpandedChange` or `selection` the whole list is one stop, and the arrow keys move between the rows. Then every row needs a `value` and must not contain controls (`end`, `action`, `select`, `tick`).

- `keys` calls `onAction(value)` on Enter. Without `onAction`, Enter follows the row's link.
- `onExpandedChange` makes the list a tree. Give each row its `level`, and `expanded` where it has children. Render the children only while their parent is open. → opens a level, ← closes it.
- `selection` takes a `createCollectionSelection`: a press selects one row, Ctrl or Cmd adds one, Shift selects a range. With `checklist`, each press adds or removes a row.

**Results of a search field.** With `results`, the focus stays in the field above the list, such as a [`SearchHead`](/en/ui/v2/dialogs-and-overlays/search-head), and the row whose `value` is `results.marked` is marked. The field moves the mark. The rows need a `value`, hold no controls, and are no stops of the Tab key. A row with `href` is still a link: Ctrl or Cmd with a press opens it in a new tab. Its title is not underlined.

<Props of="List" />

<Props of="ListGroup" />

### VirtualList

Use a `VirtualList` when a list can grow without limit. It only draws the rows in view. For a short list, a [`List`](/en/ui/v2/lists-and-tables/list) is simpler. For rows with columns, use a [`Table`](/en/ui/v2/lists-and-tables/table) with `virtual`.

- Pass the loaded entries as `items` and a stable `rowKey`, never the index.
- `lines` must match the number of lines in your rows. All rows have the same height, so nothing in a row may wrap or unfold.
- Use `row={(item, index) => …}`, where both are functions. The row then keeps its focus and an open menu when new data arrives. With `children` the row is built again for each new object.
- To load more entries at the end, pass a query as `paging`.
- `restoreKey` brings people back to the same place after a reload or Back.

#### Details

**Load pages.** `createInfinite` from `@k2b/stdlib/solid` has everything `paging` needs. You flatten its pages into `items` and remove duplicates:

```tsx
const q = query.createInfinite({
  source: () => props.filter,
  initial: { source: props.filter, pages: [{ ...props.firstPage, filter: props.filter }] },
  // each page says which filter it answers
  loadPage: async (filter, { cursor, abortSignal }) => ({ ...(await readInvoices({ filter, cursor, signal: abortSignal })), filter }),
  getNextCursor: (page: { nextCursor?: string }) => page.nextCursor,
});
// While a new filter loads, the query still holds the pages of the old one.
const shown = () => q.pages()[0]?.filter;
const rows = createMemo(() => {
  const seen = new Set<string>();
  return q.pages().flatMap((page) => page.items).filter((row) => !seen.has(row.id) && seen.add(row.id));
});

<Show
  when={shown() === props.filter}
  fallback={
    <Show when={q.error() && !q.refreshing()} fallback={<Loading rows={3} />}>
      <Failed text="The invoices could not be loaded." onRetry={() => void q.refresh()} />
    </Show>
  }
>
  <VirtualList
    label="Invoices"
    items={rows()}
    rowKey={(invoice) => invoice.id}
    restoreKey={`invoices:${shown()}`}
    paging={q}
    row={(invoice) => <Row lines={[invoice().name, invoice().customer]} href={`/invoices/${invoice().id}`} />}
  />
</Show>
```

The outer `Show` matters. If a new filter fails to load, the query keeps the old cursor. A retry at the end of the list would then ask the new filter with the old cursor.

- **When it loads.** The next page loads shortly before the end comes into view. While it loads, the list shows three placeholder rows. If your rows have more than text, describe them with `loadingShape`, such as `{ lead: "avatar", time: true }`.
- **When a page fails.** The list shows the error with a retry button and never retries by itself. `error()` belongs to the whole query, so a failed refresh shows there too. After ten pages in a row without rows it also stops and offers the button.
- **Earlier pages.** Add `hasPrevious()` and `loadPrevious()` to the paging object. Put the new entries in front of `items`, then resolve the promise. The view stays where it is. Reject when loading fails.

**Return to the same place.** Build `restoreKey` from everything that changes the rows: the route, the folder, the filter. Two lists with the same key share one place. Take the filter from the pages you show, not from the one that was requested. Leave the key out for entries that exist only in the browser. The key of the top row is kept in session storage, so `rowKey` must not contain secrets.

**Go to a row.** `initialKey` opens the list at one row, such as today. A restored place wins over it. Later, use `ref`, because a row out of view is not in the page:

```tsx
let list: RowsHandle | undefined;
<VirtualList ref={(rows) => (list = rows)} … />;
const next = (current: string) => list?.reveal(nextKey(current));
```

`reveal` scrolls to the row and focuses it. It returns `false` for a row that is not loaded. A `Table` with a `rowKey` has the same `ref`.

**Groups.** `group(row)` returns `{ key, label, count? }`. The rows of a group must follow each other. The heading looks like a `ListGroup` and stays in view while its rows scroll. In a history with `loadingShape={{ lead: "timeline" }}` the groups are days and keep their quieter look.

**Your own column names.** If your rows draw their own columns, pass the line with the names as `head`. It stays in view above the rows, and the headings of groups stand below it. It may have any height, and you can hide it on the phone. For columns of data, use a [`Table`](/en/ui/v2/lists-and-tables/table), which brings its own headings.

**Other row heights.**

- `rowHeight="auto"` with `lines={2}` is for entries that unfold, such as `<Digest.Event timeline virtual … />` with `loadingShape={{ lead: "timeline" }}`. Keep the open entries in your state, by their ID.
- `rowHeight={72}` with `loadingRow` is for rows in your own markup. The number is the exact height of every row.

**Search, print, export.** The browser's search finds only the rows in view. Offer a search on the server, and print or export from the full data.

<Props of="VirtualList VirtualOptions VirtualPaging RowsHandle" />

### VirtualTableBody

Use it when you draw a `<table>` yourself and it has too many rows to draw at once. Put it where the `<tbody>` stood. Your markup and your styles stay. For every other table use [`Table`](/en/ui/v2/lists-and-tables/table) with `virtual`.

- The table needs `table-layout: fixed`, a width on every head cell but one, and no vertical `border-spacing`. Otherwise the columns change while people scroll.
- `row` returns exactly one `<tr>`.
- A group heading is an entry of its own in `items`.

```tsx
// .records { table-layout: fixed; border-spacing: 0 }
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

#### Details

- **Row heights.** Rows may differ in height. `estimate` is used until a row was drawn once. Return a different number for each kind of row, such as 41 for a heading and 32 for a row, so the scrollbar stays right.
- **Load more.** Put your “Show more” row with its retry into a second `<tbody>`, as above. With `paging`, as in [`VirtualList`](/en/ui/v2/lists-and-tables/virtual-list), the next page also loads by itself near the end.
- **Return to the same place.** `restoreKey` works as in `VirtualList`. Without `paging`, the body can only return to rows that are loaded. Load the earlier number of rows again yourself and pass `loading` until they are there.
- **Screen readers.** Set `aria-rowcount={-1}` on the table while more rows exist than are loaded. If the head has more than one row, pass `headRows`.

<Props of="VirtualTableBody" />

### Row

A `Row` is one entry of a [`List`](/en/ui/v2/lists-and-tables/list) or a [`VirtualList`](/en/ui/v2/lists-and-tables/virtual-list). `lines` holds one to three lines of text. The first is the title.

- Open the entry with `href`. Add `onNavigate` to open it in place. Use `onOpen` only when the entry has no address.
- Put one thing before the text: an `icon` for the kind, a `mark` for a thing with its own colour or picture, an `avatar` for a person, a `state` for a run or a job, or a `tick` for a task.
- Give a row at most one `action`. Further actions go into a menu in `end`.
- Mark the entry that is open with `current` and one that waits for the reader with `yours`.

#### Details

- **Tasks.** `tick` marks a task as done without opening it. It is not a selection: a row has either `tick` or `select`.
- **Long text.** Three-line rows and all rows in a `VirtualList` cut each line. Set `wrapMiddle` to let the second line of a three-line row wrap, such as a note in a history.
- **Marks.** Keep `marks` in a three-line row to one `Chip` or `Text` beside small icons. States that people must always read in full go into `states`, below the lines.
- **Levels.** `level` from 1 to 6 indents a row, such as the headings of a note. With `treeLines` on the list, lines connect the levels.
- **Phone.** A one-line row, and a two-line row without `time`, puts its `action` below the text. In a list whose every row has an action of one short word, set `actionBeside` to keep it beside the text in two-line rows.
- **Narrow lists.** In a row with two or three lines, an `action` beside `time` or `actionBeside` goes below the text when less than 160 px would stay for the title.
- **Actions on hover.** `endOnHover` shows `end` only under the pointer or with the focus. Touch screens do not show it at all, so offer the same actions in a [`Menu.Context`](/en/ui/v2/actions-and-menus/menu-context) or where the entry opens.

<Props of="Row" />

### NowLine

Put a `NowLine` between two rows of a list that is ordered by time, such as today's appointments. `nowIndex(keys, now)` returns the index of the first row after now. Render the rows before it, then the line, then the rest.

#### Details

- The line takes no height, so no row moves when it appears or changes its place. Update `time` yourself, for example once a minute.
- A row that starts exactly now stays above the line.
- `nowIndex` compares the keys as they are. Use keys that sort correctly as text or as numbers, such as `"08:30"`, not `"8:30"`.

<Props of="NowLine" />

### Pending

Use `Pending` above a table or a list for work that needs attention first. Each tile is one kind of work. It leads to the work or sets the filter that shows it.

- Give the section a `label`. Screen readers read it; there is no visible heading.
- Leave out `count` for a hint without a number.
- Without items it renders nothing, so you need no condition around it.
- Pass `loading` while the first items load. Placeholders then hold the space. During a refresh, keep the old items.
- Put it in `above` of the [`Pane`](/en/ui/v2/frame/pane) that holds the table. It then stands before the search. [FilterBar](/en/ui/v2/filter-sort-group/filter-bar) says what scrolls away and what stays in view.

```tsx
<Pending
  label="Waiting work"
  items={[
    { mark: { icon: "truck" }, label: "Confirm deliveries", count: 3, href: "/deliveries" },
    { mark: { icon: "package" }, label: "Reorder tape", detail: "Warehouse", href: "/supplies" },
    { mark: { icon: "file-check" }, label: "Review offers", count: 2, due: { label: "Tomorrow", tone: "warn" }, href: "/offers" },
  ]}
/>
```

To use a tile as a shortcut for a filter, pass `current` while the filter is set. The tile stays highlighted and shows a ×. Its target must then take the filter away:

```tsx
<Pending
  label="Waiting work"
  items={[
    {
      mark: { icon: "bell" },
      label: "Send reminders",
      count: overdue(),
      current: filter() === "overdue",
      href: filter() === "overdue" ? "/orders" : "/orders?filter=overdue",
      onNavigate: (event) => {
        event.push();
        setFilter(filter() === "overdue" ? undefined : "overdue");
      },
    },
  ]}
/>
```

When the figure of a tile depends on a small selection, pass it as `choice`. The chosen option stands directly after the label. A press on it opens only the list, a press beside it opens the tile:

```tsx
<Pending
  label="Money"
  items={[
    {
      mark: { icon: "building-bank" },
      label: "Income",
      detail: "December",
      amount: income(),
      href: "/income",
      choice: {
        label: "Account",
        options: [
          { value: "daily", label: "Daily account" },
          { value: "savings", label: "Savings" },
        ],
        value: account(),
        onChange: setAccount,
      },
    },
  ]}
/>
```

#### Details

- The width of the section decides the columns: one below 880 px, two from 880 px, three from 1560 px and four from 2340 px. Four tiles stay in two columns until there is room for four.
- Below 520 px, a list of five or more tiles shows the first three and "Show more". A tile with a set filter always stays visible.
- Keep an item's `label` the same when its filter is set or its number changes. The label tells which tile keeps the focus. Put the number into `count`.
- The color of a `mark` has no effect here. The symbol turns red when `due.tone` is `"bad"`.
- Long labels and details are cut, and a tooltip shows the full text. `amount` and `due` are never cut, so keep them short.
- A long option of a `choice` is cut too and never moves the `amount`. Its `label` is not visible. Screen readers read it before the chosen option.
- While the figure for a new choice loads, leave out `amount` and keep a `detail`, such as "Loading…". The tile and its choice then stay where they are. Do the same when there is no figure or it could not be loaded.

<Props of="Pending PendingItem PendingChoice" />

### Table

Use a `Table` when people compare values across rows: amounts, dates, states. For things people only read and open, a [`List`](/en/ui/v2/lists-and-tables/list) is easier.

- Always pass `phone`. It returns the lines a row shows in a narrow pane. Without it the table scrolls sideways.
- Always pass `rowKey` when the data can refresh. Rows then keep their focus, their selection and their place.
- Open a row with `open={(row) => ({ href })}`, so people can open it in a new tab. `current` marks the row that is open.
- Set `align: "end"` on amounts. Give every column after the first a `width`, so its values fit and the first column gets the free width.
- For a long table add `virtual`, and `paging` when more rows load at the end.

#### Details

**Columns.** Text is cut at the column's edge. With `wrap` a column of text breaks into several lines instead. A cell with `{ lines: [first, second] }` shows two texts. Show a state as `<Chip status="warn" quiet>Waiting</Chip>`. Hide a column in a narrow table with `drop` or `from`. `below` is the counterpart of `from`: the column shows only under that width of its pane and is gone from exactly that width on, so `{ title: "Amount", below: 900 }` gives way to `{ title: "We receive", from: 900 }` and `{ title: "We pay", from: 900 }`, with the same `sort` for both forms. A column with both shows between the two numbers, and never when `below` is not larger than `from`. In a short table whose values explain themselves, `head={false}` hides the headings. Such a table cannot be sorted, resized or selected as a whole.

**Two texts in a cell.** `{ lines: [first, second] }` shows a text and a quiet second one, such as a person and their team. They stand beside each other when the table is at least 80 px wider than its columns. In a narrower table the second text stands under the first. All rows change together, and the first picture from the server is already right.

- Rows are 40 px high with the texts beside each other, or 44 px with a `mark`. With the texts under each other they are 52 px high.
- The table adds up the widths you declare. A column without a `width` counts 160 px, the checkboxes 44 px and the "…" menu 44 px. Hidden columns and widths that people dragged do not count.
- Where the room ends, the second text is cut first. The pointer then shows both texts in full.
- With `align: "end"` the second text stands before the first, so the numbers still end at one edge.
- A column with two texts gets up to 160 px of the free room, unless its width is `{ fixed }`. The column with the free width gets the rest. If it holds buttons, declare the `width` they need, or `wrap`, so they stay in reach.
- Put at most two facts into a cell. Give a third one, such as the time of the last run, a column of its own.
- The texts always stand under each other in a table with a `wrap` column, with no declared `width`, with `tree` or with `select={{ mode: "row" }}`. The phone rows keep their form too.

**The free width.** The column that opens the row takes the free width. All other columns keep the width you declare. These rules decide in every table, already in the first picture from the server:

| Your columns | Column with the free width |
| --- | --- |
| One has `rest: true` | That column. Use it when a long text does not open the row, such as a log message after its time. |
| None has `rest`, one or more have `wrap` | The first one with `wrap`. |
| None has `rest` or `wrap` | The first column whose width is not `{ fixed }`. |
| All widths are `{ fixed }` | The first column. |
| That column is hidden or leaves with `drop`, `from` or `below` | The same rules again, for the columns that stay. |

- A column without a `width` is 200 px wide. Where the table has less room, these columns share it equally, down to 52 px each.
- The last column is at least 52 px wide, also when you declare less, so its button can be pressed. A column of symbols keeps its own width.
- When all declared widths together need more room than the table has, the table scrolls sideways. With `createTableLayout`, columns without a saved width first shrink to their `min`.

**Actions in a row.** Give a column `actions` instead of `cell` when people decide about many rows, such as approving orders. Each action fills its part of the cell, as wide as the lines and as high as the row. A click there never opens the row. A column holds text or actions, never both.

One or two actions in words, or what became of them:

```tsx
{
  title: "Decision",
  width: { min: 200, default: 260 },
  actions: {
    name: (order) => order.number,
    words: (order) =>
      state()[order.id] ?? [
        { label: "Approve", icon: "check", onClick: () => approve(order.id) },
        { label: "Reject", icon: "x", danger: true, onClick: () => reject(order.id) },
      ],
  },
}

async function approve(id: string) {
  put(id, { state: "running", label: "Approving…" });
  const result = await send(id);
  if (result.ok) put(id, { state: "done", label: `Approved, ${result.time}`, undo: () => withdraw(id) });
  else put(id, { state: "failed", label: "Not approved", reason: result.message, retry: () => approve(id) });
}
```

One to three symbols, one function for each place:

```tsx
{
  title: "Tools",
  actions: {
    name: (order) => order.number,
    symbols: [
      (order) => ({ label: "Bookmark", icon: "bookmark", pressed: order.kept, onClick: () => toggle(order.id) }),
      (order) => ({ label: "Print", icon: "printer", href: `/orders/${order.id}/print` }),
      (order) => (order.draft ? { label: "Delete", icon: "trash", danger: true, onClick: () => remove(order.id) } : undefined),
    ],
  },
}
```

- `name` says what the row is called. Screen readers hear it after every action, as in "Approve: 2026-114".
- Return an action, or a state: `running`, `done`, `failed` with its `reason`, or `blocked` with its `reason`. The table supplies the turning symbol, "Undo" and "Try again". With `undo` the whole result takes the action back. After a failure the whole cell tries again.
- Set `blocked` on an action to keep it in view while it cannot be done. The text says why, and shows in the hint.
- Declare the columns once and read the state inside `words` and `symbols`, as above. Columns that you build anew with each state draw their cells again, and the keyboard loses its place.
- Set the new state in the same click, before you wait for the server. The table does not read what `onClick` returns. Handle a failure yourself and show it as `failed`, or nobody learns of it.
- After a click, and after the action in the cell changes, the cell takes no click until the pointer leaves it or 0.8 seconds pass without a click. This way a double click on "Approve" never presses "Undo". A switch with `pressed` can be clicked again at once.
- When another action comes under a pointer that stands still, it takes a click after 0.3 seconds. This happens when people scroll, or when a row above it leaves the list.
- Each symbol is 44 px wide, plus 1 px for the line before the column, and you cannot set a width. Words get 240 px unless you declare a `width`. Choose it for your longest result.
- The head of a column of symbols shows no text. Its `title` stays for screen readers and in the `ColumnMenu`.
- If people can hide columns, set `hideable: false` on the column that opens the row. Actions never open it.
- The phone rows do not show the column. Offer the same actions in `menu`, or on the page of the row.

**Headings.** The column headings and the current group stay in view while the rows of a table scroll, wherever it stands in a `Pane`: directly, in a `Section`, or in elements of your own. They stand below what stays at the top of the column. An element of yours with `overflow: hidden` around the table takes them along, so use `overflow: clip` there. A browser without scroll timelines lets the headings of a table scroll away when the table scrolls sideways inside an element of yours. A table in the open details of a row keeps its headings below those of the table around it, unless that table scrolls sideways inside a `Section` or an element of yours: there they scroll away.

**Width of the columns.** People drag the line between two headings. It reacts 13 px wide and turns blue. The column before it gains what the next one gives, down to the `min` of the next one, and no other column moves. While they drag, the line runs down the whole table, and Escape puts both columns back. A double click gives both their default width again.

- With the keyboard, Tab reaches the line. The left and right arrow keys move it 8 px, with Shift 64 px. Home and End go to the limits, and Enter resets both columns.
- On a touch screen a short line between the headings shows where to drag. Its target is 42 px wide and as high as the heading. A tap within 7 px of the line only selects the line. A tap farther away goes to the heading under it, so a narrow column still sorts. A finger that moves down scrolls the page.
- In a pane narrower than 480 px only a table with `createTableLayout` has lines to drag.
- There is no line beside a column with `{ fixed }`. With `createTableLayout` there is also none beside a column without a `width`.
- Without `createTableLayout` the new widths last until the page loads again.

**The menu of a row.** `menu={(row) => entries}` adds a "…" at the end of each row that has entries. It always shows and fills its cell. A right-click, a long press and Shift+F10 open the same menu. The column keeps its room also while no row shown has entries, so nothing moves when one gets them. Leave `menu` out where no row ever has entries: the table then has no such column.

**Selection.** Create one `createCollectionSelection({ ids, isDisabled, scope })` and pass `[...selection.selected()]` and `selection.replace` to the table. Tiles of the same data can share it.

- The checkbox in the head selects the loaded rows.
- To select every result on the server, pass `scope: () => ({ key, total })` and offer `all` in the [`SelectionBar`](/en/ui/v2/actions-and-menus/selection-bar) with `selection.allResultsSelected()` and `selection.selectAllResults`. Change the key when the search, the filters or the permissions change, but not for sorting or another page.
- `selection.value()` returns `{ kind: "ids", ids }` or `{ kind: "all", scope, except }`. Check the result and the permissions again on the server before you act on it.
- `select.unavailable(row)` returns the reason why a row cannot be selected. Remove its key yourself if it was selected before.

**Sorting.** With a [list query](/en/ui/v2/filter-sort-group#definelistquery), create `const order = tableOrder({ query, state, href, onChange })` once and give the column `sort: order.by("amount")`. Leave out `href` to sort in place. Without a query, give the column a link or an action as `sort` and tell the table the current order with `sort={{ column: 1, direction: "ascending" }}`. The column number starts at 0.

- Keep the rows on screen while the server sorts. Pass `pending: () => request()?.sort` to `tableOrder`. The arrow of the pressed heading then pulses.
- Use only the latest answer, and change the rows, the order and the address together. If it fails, keep the old order and offer a retry.
- Use `loading` only for the first load or for a different set of rows. Remove old rows at once when the permissions change.

**Filter in a heading.** See [A filter in a column heading](/en/ui/v2/filter-sort-group#a-filter-in-a-column-heading).

**Groups.** `group(row)` returns `{ key, head, count, meta, action }`. Rows with the same `key` must follow each other, also across pages. `count` is the number for the whole group, including rows that are not loaded. When `head` is text, a press on it folds the group. When `head` is a link, only the arrow folds. Pass `collapsed` and `onCollapsedChange` to keep the state yourself. If the groups are only headings, such as days, set `groupsFold={false}` on the table. The heads then have no arrow, and every row stays in view.

**Sums of a group.** `sums` in the result of `group(row)` shows a sum below the figures of its column, by the `id` of the column:

```tsx
<Table
  columns={[
    { id: "customer", title: "Customer", cell: (row) => row.customer },
    { id: "receive", title: "We receive", align: "end", cell: (row) => row.receive },
    { id: "pay", title: "We pay", align: "end", cell: (row) => row.pay },
  ]}
  group={(row) => ({
    key: row.status,
    head: () => row.status,
    sums: { receive: totals[row.status].receive, pay: totals[row.status].pay },
  })}
  // rows, rowKey, …
/>
```

- Give each sum as finished text, or as a function that returns an element, such as `() => <Text>€1,240.00</Text>`. The table calculates nothing.
- A sum moves with its column when people drag a line, scroll sideways or change the columns. Where the column is hidden, so is its sum.
- If you also give `meta`, it shows only where no sum does. That includes the phone form, which has no columns.
- The first column with text holds the name of the group, so a sum for it never shows. A long name ends before the first sum. Its full text shows on hover, and when the keyboard is on the arrow that folds the group or on the link in the name. With `groupsFold={false}`, a name without a link takes no focus and shows its full text on hover alone, so keep such names short.
- In a table with `select` or `sticky`, the name, the count and the action stay while the columns scroll sideways, and give way only where a sum stands.
- `action` stands after the name and the count.

**Long tables.** `virtual={{ restoreKey }}` draws only the rows in view. `restoreKey`, `initialKey`, `paging` and `ref` work as in [`VirtualList`](/en/ui/v2/lists-and-tables/virtual-list).

- Add `lines: 2` to `virtual` when cells have two texts, and `initialKey` to open at one row.
- On the phone every row is 56 px high, and a longer line is cut. With `phoneRowHeight: "auto"` in `virtual` the lines wrap, and each row is as high as its text. A number, such as `phoneRowHeight: 76` for a third line, is the exact height of every row.
- If the rows start with a person, set `loadingShape={{ lead: "avatar" }}`.
- Content above the table, such as a summary, goes into the same `Pane` and scrolls away.

**Rows that unfold.** `expand` shows more about a row directly below it. It needs a `rowKey`, and one row is open at a time. Escape closes it. An open list, or a field of yours that calls `event.preventDefault()` in its `onKeyDown`, takes the key first, in the row and in the details.

- `content(row)` is built only while its row is open, and again when the row gets a new object. Keep typed text or an open menu in your own state if it must survive a refresh.
- `when(row)` leaves out the arrow for rows without details.
- Pass `open` and `onOpenChange` to keep the open row in the address.
- If the rows have no `open` target, a press anywhere on a row unfolds it.

**Columns people can change.** `createTableLayout` lets people hide and resize columns. Pass it to the table as `columns` and to a `ColumnMenu`. Read the saved layout on the server, so the first picture is already right:

```tsx
// Server
const initial = readTableLayout(request.headers.get("cookie"), "stock-items");

// Island: pass only `initial` to the browser
const layout = createTableLayout<Item>({
  key: "stock-items",
  initial: props.initial,
  columns: [
    { id: "name", title: "Article", cell: (row) => row.name, width: { min: 180, default: 300 }, rest: true, hideable: false },
    { id: "place", title: "Location", cell: (row) => row.place, width: { min: 120, default: 180 }, from: 820 },
    { id: "status", title: "Status", cell: (row) => row.status, width: { min: 100, default: 140 } },
  ],
});

<Pane label="Stock" status={<Bar end={<ColumnMenu layout={layout} />} />}>
  <Table label="Articles" columns={layout} rows={props.items} rowKey={(row) => row.id} />
</Pane>
```

- Give each column a stable `id`. The key and the IDs may use 1 to 64 letters, digits, `_` and `-`.
- Define only the columns the person may read. `hideable: false` keeps a column visible.
- With `key`, the choice is kept in a cookie of this browser. To keep it in the person's account, pass `value` and `onChange` instead of `key` and `initial`. Then saving and errors are up to you.
- If saving fails, the choice stays on screen and the menu offers a retry. A control of your own can use `layout.unsaved()`, `layout.retry()` and `layout.reset()`.
- Widths that people change are saved once, when they let go. A saved width that no longer fits stays saved, and the table shows as much of it as it has room for.

**Edit cells.** Give the column an `id` and an `editor`, and the table a `rowKey`. People start with a double click, the pencil, Enter or F2, save with Enter and leave with Escape.

```tsx
const columns = [
  { id: "name", title: "Order", cell: (row) => row.name },
  {
    id: "gross", title: "Gross", align: "end", cell: (row) => money(row.grossCents),
    editor: {
      input: "number", scale: 2, unit: "€", value: (row) => row.grossCents,
      readOnlyReason: (row) => (row.imported ? "Imported amount" : undefined),
      validate: (value) => (value <= 0 ? "Enter a positive amount." : undefined),
      save: (row, value, { signal }) => updateGross(row.id, row.revision, value, signal),
    },
  },
  { id: "net", title: "Net", align: "end", cell: (row) => money(row.netCents), readOnlyReason: "Calculated from the gross amount." },
] satisfies Column<Order>[];

<Table
  label="Orders"
  rows={orders()}
  rowKey={(row) => row.id}
  columns={columns}
  readOnlyReason={(row) => (row.final ? "Order complete" : undefined)}
/>;
```

- `input` is `"text"`, `"number"`, `"date"` or `"select"` with `options`. A date is a string like `2026-12-18`, and with `clearable: true` it can be `""`.
- For exact amounts set `scale`. With `scale: 2`, `value`, `validate` and `save` all work in whole cents. With `nullable: true` an empty field is `null`.
- `save` gets the row as it was when editing started. Check permissions, value and revision on the server, and update the row before you resolve. Totals and other calculated values are up to you.
- Return nothing on success. Return `{ kind, message }` to keep the draft: `invalid` for a wrong value, `retry` when saving again is safe, `conflict` when someone else changed the row, `blocked` when the person may no longer write. For a conflict, also pass the new row to the table, so people can compare.
- If the promise is rejected, nobody knows whether the value was saved. The row stays locked until you give the table a newly loaded row object.
- `readOnlyReason` explains why a row, a column or one cell cannot be edited. Return `undefined` where editing is allowed.

**Coming from `DataTable`.** `ariaLabel` is now `label`, `getRowId` is `rowKey`, a column's `header` is `title`, and `cell` returns the formatted value. Replace `onRowClick` with `open`, and `hasMore`, `loadingMore` and `onLoadMore` with `paging`. Search and filters move into a [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar). Replace `persist` with `createTableLayout`. Widths saved by the old table are not used.

<Props of="Table Column ActionsColumn CellAction CellStatus ColumnMenu" />

<Props of="TableExpand" />

### Trees

Use a tree when entries contain other entries. Places in the sidebar go into the `tree` of a [`Nav`](/en/ui/v2/frame/nav) group, built with `navTree`. Rows with columns use the `tree` of a [`Table`](/en/ui/v2/lists-and-tables/table). For a plain list with levels use `onExpandedChange` on a [`List`](/en/ui/v2/lists-and-tables/list).

- A press on the name opens the entry. A press on the arrow only shows what is inside.
- Load the children when an entry opens for the first time: mark it as a branch and pass `load`. Then add the children to your data.
- Leave out `expanded` and the tree keeps the open branches itself. It starts with the way to `current`.

#### Details

- **Keyboard.** The tree is one stop of the Tab key. ↑ and ↓ move, → opens a branch and goes into it, ← closes it or goes to the parent.
- **Phone.** A table shows only its top level on the phone. Its folders must therefore open as pages.
- **Failed loads.** When `load` rejects, the branch shows it, and opening it again tries again.
- **More pages in a table.** Top rows use `paging`. Inside a branch, `more(row)` says that more children exist and `loadMore(row, { signal })` loads them. Every call must add rows or end the level. Otherwise the table shows a retry.
- **After a reload.** Open branches are not saved. Keep `expanded` in the address or in your data if they should stay open. A long table also needs `virtual` with a `restoreKey` to return to its place.

<Props of="NavTree NavTreeNode TableTree" />

### StatusRow

Use a `StatusRow` as the `status` of the [`Pane`](/en/ui/v2/frame/pane) above a list or a table. `lead` says one thing that is true for the whole list, such as “Synced 09:42”, and `facts` add to it. The number of entries [belongs on the tab or in the sidebar](/en/ui/v2/rules#numbers). All props are explained at [`StatusRow` in Frame](/en/ui/v2/frame/status-row).

- Put what must always be readable into `lead`. In a narrow row the facts disappear first.
- Put an exception into `marks` as a tinted chip, such as `<Chip status="bad">1 without access</Chip>`.
- For filters people combine, use a [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar).

#### Details

- **Links.** `href` turns the lead into a link, but only without `status`. A fact can have its own `href`. Do not link to something that is already on this page.
- **Marks.** Only chips, no buttons: a chip without room is hidden but could still receive the focus. `missing() > 0 && <Chip …/>` is fine, and nothing moves when it appears.
- **Selection.** While rows are selected, a [`SelectionBar`](/en/ui/v2/actions-and-menus/selection-bar) floats over the rows. Use `selection` on the `StatusRow` only when another bar, such as unsaved changes, already takes the bottom of the page.
- **Floating bars of your own.** Give a toolbar that floats over the page the class `k2-floatbar`. Add `k2-floatbar-plain` when it is always there, such as the formatting bar of an editor.

<Props of="StatusRow" />

### Pane.Split

Use a `Pane.Split` for columns side by side, usually a list and its open entry. Each column is a [`Pane`](/en/ui/v2/frame/pane).

- Mark the open entry with `detail` and render it only while something is open. Keep what is open in the address.
- Give the detail a `back`. On the phone it takes the whole page and needs the way back to the list.
- Give the list a `width` with `min` and `default`, so people can drag it wider. The other column takes the rest.

#### Details

- **Narrow windows.** Below 1024 px the open detail takes the whole page, and other panes stand one below the other. Do not write media queries for this.
- **Third column.** `side` marks a column with facts about the main one. It needs exactly one main column before it to move below it or into a drawer.
- **Columns that come and go.** Return `undefined` for a pane that is not there, never `false`. `false` still draws a divider.
- **Keep the widths.** `persist` saves dragged widths, see [Keep dragged widths on reload](/en/ui/v2/frame#keep-dragged-widths-on-reload).

<Props of="Pane.Split Pane" />

### Empty · Loading · Failed

These three stand where the rows would stand. The head, the filters and the count above stay in place.

- [`Empty`](/en/ui/v2/states-and-notices/empty): the data has loaded and there is nothing to show. Say why and offer the next step.
- [`Loading`](/en/ui/v2/states-and-notices/loading): the rows are on their way. Give it the shape of your rows, so nothing moves when they arrive.
- [`Failed`](/en/ui/v2/states-and-notices/failed): the rows could not be loaded. Always pass `onRetry`.

If old rows are still on screen when a refresh fails, keep them and show a [`Notice`](/en/ui/v2/states-and-notices/notice) with a retry.

#### Details

A `Table` has its own `loading` and `empty` props, so do not replace the table with these components. Leave the current rows in the table while it reloads. The placeholders then take their shape. Without rows, the table keeps room for two lines of text.

<Props of="Empty Loading Failed" />

## Not in v2 yet

Reorder by dragging. Until it ships, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Open an entry by `href`; add `onNavigate` to open it in place. Give every wide table a `phone(row)`.
- Put the count on the tab or on the entry in the sidebar, and work that is due into [`Pending`](/en/ui/v2/lists-and-tables/pending). The [design rules](/en/ui/v2/rules#numbers) say why.
- Keep row text and the `lead` of a `StatusRow` short; what is longer than its place is cut with "…". Each fact has its own `facts` entry, so it stands whole or gives way whole; an exception goes in a tinted chip in its `marks`. Below 600 px of row the chips never cut the lead: those without room beside it take a line under it, and the row grows by that line. Core's browser tests catch a cut lead with `cutStatusWords`.
- Show a row's state at the row: a slot without a value says "Missing" in its warn or bad tone, a tool that is off says a quiet "Off", the default entry carries its mark after its name ("Default · built in").

### Don't

- Repeat the rows above them: no summary such as "4 of 4 classes assigned · Off: Live dictation, Decision" or a count of each state, and no group head over one row with the same name ("Standard" over the row "Standard"); keep one list and mark that row. Core's browser tests catch an echo group with `echoGroups` from `apps/cloud/services/core/src/pages/admin/head-rule.test-fixture.ts`.
- Draw your own lines between rows or around a table, or end a pane with a line: the last section and a bar that ends a pane draw none, and a group that opens and closes is a `Section` with `open` and `onOpenChange`, not a `Bar` with a text button. Core's browser tests catch a line under the last part with `trailingLines`.
- Open entries with `onClick` when they have an address, or put `Failed` beside rows that stay; a `Notice` with a retry says that a refresh or the next page failed.
- Shrink columns on the phone; `drop` them.

## Next

[Actions and menus](/en/ui/v2/actions-and-menus)

A linked status lead shortens its words with an ellipsis before its quiet chevron. Its full statement remains available on hover and to screen readers; the filters and the row keep their size.
