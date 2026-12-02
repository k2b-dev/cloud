---
thumbnail: table
---

# Lists and tables

Many things of one kind. Use a `List` when each entry reads as a line of text, a `Table` when people compare values across rows. Both open an entry by its address.

Each line shares one text baseline across its cells and end; icons centre on the text, and lead marks stay centred beside multi-line cells. Keep a row to at most two type styles (font, size, weight); colour carries quiet and state inside them, and an accent is colour OR weight, never both. Codes such as `B-05-1` use the row font with tabular figures; units keep its size, only quiet. Reserve monospace for a `Facts` value read or copied sign by sign. Give names and codes room, wrap at word boundaries or hide a lesser column on narrow widths; never cut them mid-word.

Quiet status chips inherit the row's weight, including warning and failure states in `Row states`. Their colour and mark carry the state, so they add no third type style.

## A table to compare

Open invoices with a status row: the lead says how many, the figures follow, the filter sits at the end. Each row opens its invoice and has one deed. Switch the state: empty, loading and failed stand where the rows would stand, and nothing above them moves.

<Example recipe="table" height="440" default="Rows" />

## A list beside the open entry

Sources of Pulse: two-line rows, the open one tinted, its detail beside the list. The open entry is in the address, so reload and back show the same. On the phone the detail leaves and an entry opens as its own page.

<Example recipe="list-detail" height="560" default="Open" />

`Row select={{ selected, mode: "tint" }}` marks the row currently chosen for pairing with the selection tint and `aria-current`, without a checkbox or selection keys; the application owns changing the choice.

## Folders as a tree

Files with its folder tree: the sidebar's `Nav` group takes a `tree`, the table takes `tree` for rows in levels. The open folder comes from the address, so the way to it stands open on the server's page. The arrow, or Right and Left, folds a folder without opening it; a press on its name opens it. Load only what opens: a folder loads its children the first time it opens (`load`), a level with thousands of entries ends in "Weitere laden", and a folder that failed to load shows a red mark until opening it again works.

<Example recipe="tree" height="560" />

## List or table?

### List

- Each entry reads as one thing: a message, a source, a task.
- One to three lines per entry, a time, a few marks.
- A detail opens beside it (`Pane.Split`).

### Table

- People compare values down a column: amounts, dates, states.
- They sort by a column, select many rows or group them.
- On the phone it becomes two-line rows (`phone`).

`Chip amount="in"` shows text on the surface, `amount="out"` secondary text on n100; both keep a control border and a direction arrow. Supply the sign in the text. An app can set `--k2-amount-in` and `--k2-amount-out` on its scope to readable text colours; the badge derives a 10% tint from that ink on its neutral ground. Without those tokens the neutral colours stay. Supply theme-specific inks that keep at least 4.5:1 on the tint and surface; for example teal `#0f766e` in light / `#5eead4` in dark and violet `#6d28d9` / `#c4b5fd`.

`variant="mark"` keeps only the arrow in a circle and the number, with a transparent outer ground. Both variants can stand in a table or list row and inherit the row's type, so the state adds no third type style. The arrow's accessible name says “incoming” or “outgoing” (German: “eingehend” or “ausgehend”) in the inherited locale.

```tsx
<Chip amount="in">+ 1.250,00 €</Chip>
<Chip amount="out" variant="mark">− 532,30 €</Chip>
```

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`, so this list cannot fall behind the code.

### List

Many like things, one per line; `label` names it. Every pair of rows parts with the same quiet line, including selected, current and tinted rows. The open row takes the tint of the app the rows belong to (`color`, the page's app by default); a row chosen in a selection is blue. A list ends without a line; only a grid table ends with the clear one.

A row that can be chosen (`select`) shows its box under the pointer and with the keyboard's focus, over its symbol, person or dot and in their place, so nothing moves; while anything is chosen (`active`) every row shows it. A click on the box with Shift, and Shift with an arrow key, mark a range (`range`): the app sets every row from the last one changed without Shift up to this one to `selected`. Space chooses the row. A row with `drag` can be dragged with the mouse onto a sidebar place with `drop: navDrop({ accepts, onDrop })`, such as a mail onto a folder; the place shows that it takes it, and one that refuses stays as it is. Offer the same move in the row's menu for the keyboard and the phone.

Set `Row select.unavailable` to the reason a row cannot be selected. Its disabled checkbox appears under the same conditions as other selection boxes, with the reason on hover and as its accessible description; the row still opens. Space leaves it alone and Shift+arrow skips it. The app also skips unavailable rows when applying a range. For a table, `select.unavailable(row)` returns that reason or `undefined`; select-all replaces the selection with the eligible visible keys; clearing it clears the selection. If a selected row becomes unavailable, the app must remove its key from the controlled selection.

<Props of="List" />

A long list in parts of one kind, such as an activity by day or the members of a group as people and agents, takes `ListGroup` between its rows: a head in the row's type with its count quiet beside it ("Heute 20"), the clear line and 16 px of air above it, no line under it, so groups part more strongly than rows and no two lines meet. The count is a number in the page's language. Optional `action` adds one quiet text action after the label and count, on the same baseline. The head supplies its small size, as `Tools` does; no size prop is needed. Parts that are read on their own, with their own head and deeds, are `Section`s; the groups of a table are its `group`.

<Props of="ListGroup" />

### Row

One entry: one to three lines, a lead, a time, marks and one action; `current`, `unread` and `yours` mark it. `level` sets an entry 1 to 6 levels deep in a flat list, such as the headings of a note, without folding. With `treeLines` on the `List`, lines join each entry to the level above it, as a tree, and end at the last entry of each level. A symbol in the lead takes the data colour of what the row belongs to with `iconColor`, such as a date in its place's green, without the tile of a `mark`. A run or a job leads with the dot of its `state` (failed, waiting, done, running) instead of a tile, named for assistive technology. A task leads with its round `tick`: a click or Space ticks it off without opening the row, and a done task stays in its place, filled and struck through. The tick is not the square box of a selection; a row has one or the other.

In two-line rows with a time or amount and in three-line rows, `action` keeps its own column at every width. Marks of a two-line row stand at the end of its second line, marks of a three-line row at the end of its third, always before the action and never over the text. On the phone, chips as marks of a three-line row stand under its lines, whole. One-line rows and two-line rows without a time keep their action under the text on the phone. The action keeps a 44 px touch target.

<Props of="Row" />

### NowLine

"Now" between two rows of a list in time order, such as today's tasks and dates: the time at the left and a thin line in the app's colour. It takes no height, so no row moves when it comes, goes or moves on a minute later. Put it where the list's sort key says; `nowIndex(keys, now)` gives the index of the first row after now.

<Props of="NowLine" />

### Table

Columns of like things: fixed widths, cut text, dropped columns and two-line rows on the phone; the last column takes the rest of the row, or the one marked `rest` (the name, with a quiet "Geändert" after it at its width); a column of states takes `Chip status quiet`, a dot and a word. OK is the normal state: `ok` has a grey dot and its word in normal ink. `warn` and `bad` draw attention with amber or red dots and words. Other quiet states are `neutral` (a grey dot: "Online", "Entwurf"), `open` (a hollow ring: "Öffnet Sa. um 10:00") or `running` (a turning blue ring that stands still for less motion: "Läuft"). Every state keeps its word. Rows part with a quiet line, the head with a clear one; the open row takes the tint of its app (`color`), a chosen row the blue of a selection. One column may show each row's data over time as [`Ticks`](/en/ui/v2/content). On a touch screen the grips of the head stay visible; after a touch on the head each takes a 44 px target until a touch lands elsewhere.

A cell with `{ lines: [first, second] }` makes data rows 52 px high, including tables with `select`. Text starts at the top with 8 px above it; the selection checkbox stays vertically centred.

`group(row)` can return an `action` alongside `key`, `head`, `meta` and `count`. It appears as one quiet text action after the group name and figures, with the same small control size on the table and phone list. Give it a meaningful `label` and an `href` or `onClick`.

<Props of="Table Column" />

### Trees

Places in levels: a `Nav` group's `tree` (each place a `NavTreeNode`) and a table's `tree` (rows whose children stand under them). Both are one Tab stop with the keys of the tree pattern; on the phone a table shows its top level.

<Props of="NavTree NavTreeNode TableTree" />

### StatusRow

Above the rows: the one statement, key figures and filters. When a table follows directly, its column head joins this block: no line above the column labels, one clear line below them. When the table becomes a phone list without column labels, the status row keeps that closing line. While rows are selected, it becomes a selection bar. Deeds without room go whole into a "…" menu from the end, the way out stays at the end. Its `status`
(`ok`, `warn`, `bad`) puts the sign of the state before the statement in its colour, such as a check where all
sources are up to date; the statement says it in words. On the phone the key figures stay in the row's one line where
they fit, whole, and the row keeps its 52 px; put what must stay in the statement itself. A trend at the end (a `Spark`)
gives way before a word of the statement is cut for it. An exception
belongs to the statement as a tinted chip in `marks`, such as `<Chip status="bad">1 ohne Zugriff</Chip>`; it stays on
the phone. A search among the filters stands as its symbol in a row narrower than 600 px and opens over the row when
tapped, so the lead keeps its words. In a narrow row beside its detail the lead is cut and the figures fold first; the chips give way last, whole, where about a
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
- Put `Failed` beside rows that stay; a `Notice` with a retry says that a refresh or the next page failed.
- Shrink columns on the phone; `drop` them.

## Next

[Filter, sort, group](/en/ui/v2/filter-sort-group)
