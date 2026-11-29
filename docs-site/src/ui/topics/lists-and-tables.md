---
thumbnail: table
---

# Lists and tables

Many things of one kind. Use a `List` when each entry reads as a line of text, a `Table` when people compare values across rows. Both open an entry by its address.

## A table to compare

Open invoices with a status row: the lead says how many, the figures follow, the filter sits at the end. Each row opens its invoice and has one deed. Switch the state: empty, loading and failed stand where the rows would stand, and nothing above them moves.

<Example recipe="table" height="440" default="Rows" />

## A list beside the open entry

Sources of Pulse: two-line rows, the open one tinted, its detail beside the list. The open entry is in the address, so reload and back show the same. On the phone the detail leaves and an entry opens as its own page.

<Example recipe="list-detail" height="560" default="Open" />

## A day with columns

A person's day across places: late first, then today in time order, then the week. Tasks and dates share one row form, and the rows line up their columns (`List columns`, `Row cells`): the time before the lead, the place with its mark, who works on it, an urgency only where it is high. Each row keeps one line, its title whole before the note is cut. On the phone the time and the place fold into the quiet second line with the note, the urgency stays at the end of the title, and the people stay out.

<Example recipe="day" height="560" />

## Folders as a tree

Files with its folder tree: the sidebar's `Nav` group takes a `tree`, the table takes `tree` for rows in levels. The open folder comes from the address, so the way to it stands open on the server's page. The arrow, or Right and Left, folds a folder without opening it; a press on its name opens it. Load only what opens: a folder loads its children the first time it opens (`load`), a level with thousands of entries ends in "Weitere laden", and a folder that failed to load shows a red mark until opening it again works.

<Example recipe="tree" height="560" />

## List or table?

### List

- Each entry reads as one thing: a message, a source, a task.
- One to three lines per entry, a time, a few marks; or one line with up to about four aligned columns (`columns`), such as a time, a place, people and an urgency.
- A detail opens beside it (`Pane.Split`).

### Table

- People compare values down a column: amounts, dates, states.
- They sort by a column, select many rows or group them.
- On the phone it becomes two-line rows (`phone`).

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### List

Many like things, one per line; `label` names it. Rows part with a quiet line, and the open row takes the tint of the app the rows belong to (`color`, the page's app by default); a row chosen in a selection is blue. A list ends without a line; only a grid table ends with the clear one.

A row that can be chosen (`select`) shows its box under the pointer and with the keyboard's focus, over its symbol, person or dot and in their place, so nothing moves; while anything is chosen (`active`) every row shows it. A click on the box with Shift, and Shift with an arrow key, mark a range (`range`): the app sets every row from the last one changed without Shift up to this one to `selected`. Space chooses the row. A row with `drag` can be dragged with the mouse onto a sidebar place with `drop: navDrop({ accepts, onDrop })`, such as a mail onto a folder; the place shows that it takes it, and one that refuses stays as it is. Offer the same move in the row's menu for the keyboard and the phone.

<Props of="List" />

### Row

One entry: one to three lines, a lead, a time, marks and one action; `current`, `unread` and `yours` mark it. In a list with `columns` a row fills them with `cells` by key and keeps one line; give every row of that list the same end, so the columns stay one under the other. A cell that warns, such as an overdue date, holds `Text tone="bad"`. `level` sets an entry 1 to 6 levels deep in a flat list, such as the headings of a note, without folding.

<Props of="Row" />

### Table

Columns of like things: fixed widths, cut text, dropped columns and two-line rows on the phone; a column of states takes `Chip status quiet`, a dot and a word. Rows part with a quiet line, the head with a clear one; the open row takes the tint of its app (`color`), a chosen row the blue of a selection. One column may show each row's data over time as [`Ticks`](/en/ui/v2/content). On a touch screen the grips of the head stay visible; after a touch on the head each takes a 44 px target until a touch lands elsewhere.

<Props of="Table Column" />

### Trees

Places in levels: a `Nav` group's `tree` (each place a `NavTreeNode`) and a table's `tree` (rows whose children stand under them). Both are one Tab stop with the keys of the tree pattern; on the phone a table shows its top level.

<Props of="NavTree NavTreeNode TableTree" />

### StatusRow

Above the rows: the one statement, key figures and filters; a selection bar while rows are selected. An exception
belongs to the statement as a tinted chip in `marks`, such as `<Chip status="bad">1 ohne Zugriff</Chip>`; it stays on
the phone. In a narrow row the lead is cut and the figures fold first; the chips give way last, whole, where about a
word of the lead would no longer fit. A chip that must never leave belongs in the lead itself. Put only chips there, no
buttons: a chip that gave way is out of sight but still in the page. `missing() > 0 && <Chip …/>` is fine; `false`
draws nothing, so nothing moves when the exception comes or goes.

<Props of="StatusRow" />

### Pane.Split

The list beside the open entry; `Pane detail` holds the entry and leaves on the phone.

<Props of="Pane.Split Pane" />

### Empty · Loading · Failed

The states, in the place of the rows; their rules are in [States and notices](/en/ui/v2/states-and-notices).

<Props of="Empty Loading Failed" />

## Not in v2 yet

Reorder by dragging. Until it ships, use the nearest part and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Open an entry by `href`; add `onNavigate` to open it in place.
- Give every wide table a `phone(row)`.
- Put the count and key figures in the `StatusRow`, an exception as a tinted chip in its `marks`.
- Keep row text short; long text is cut with "…".

### Don't

- Draw your own lines between rows or around a table.
- Open entries with `onClick` when they have an address.
- Put "Erneut versuchen" anywhere but `Failed`.
- Shrink columns on the phone; `drop` them.

## Next

[Filter, sort, group](/en/ui/v2/filter-sort-group)
