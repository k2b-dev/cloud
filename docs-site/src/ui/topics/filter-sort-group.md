---
thumbnail: filtered-table
---

# Filter, sort, group

A list that people narrow down, order or put into groups. Each active filter reads as a sentence, the sort and the grouping stand in words, and the address holds all of it, so reload, back and a shared link show the same list.

## A table people filter

Orders with two active filters: "Status ist Offen oder In Arbeit" and "Betrag ab 500 €". The list is declared once with `defineListQuery`, in a module the server and the island both import. `FilterBar` shows the filters as statements above the `StatusRow`, and `ListOrder` shows the sort and the grouping in its `filters`. Switch the state: no order matches, the rows load, or the editor of the status filter is open.

<Example recipe="filtered-table" height="520" default="Filtered" />

## A folder: two rows above list and detail

A page head has at most two full-width rows above its list and its detail: the path with the deeds, then the filters with the count, the order and the display at the `FilterBar`'s `end`. Without a `StatusRow` under it, the bar is the status row of the list (52 px); while files are selected, a `StatusRow selection` takes its place at the same height. Switch the state: the grid of pictures, and three photos selected.

<Example recipe="files" height="720" default="List" />

## Cloud shows, the app filters

`@k2b/ui` gives the frontend and the types: the declaration, the bar, the editors and the address. It filters nothing and stores nothing.

- **The server filters.** It reads the address with `query.parse(searchParams)`, queries its own data with its own access checks, and renders the first picture from that state. It also resolves the names of lookup codes.
- **The island keeps one signal** that mirrors the address. It starts with the state the server parsed and is set in `onChange`, where the app loads its rows again. Never parse search parameters yourself, keep filter values the address does not hold, or build filter chips by hand.
- **Views live where the app decides.** Pass zero, one or more `ViewStore`s to `FilterBar views`: `device` as a cookie the server reads, `person` and `app` in the app's own table. Without stores there is no saving. Load the views on the server and give them to the head's `Tabs`; `viewIcon(scope)` gives a saved view's tab its symbol.
- **The address has a limit.** A value or a sort that would make the query longer than 2,000 characters is offered locked, with one hint under the list. A value the address cannot hold is refused at its field, and nothing is written.

## What the person sees

- **Statements.** Each filter is a sentence in the app's tint: "Status ist Eingegangen oder Geprüft", "und", "Preis ab 500 €". More than three values read "A, B oder 2 weitere". Pressing the words opens the field's editor; the small × removes the filter, and the focus moves to the next statement.
- **"+ Filter"** lists the fields, the common ones first. A field without a value is a dashed statement that applies once it has one. **"Zurücksetzen"** returns to the current view's filters in one step and keeps the view itself (`view` in the address), as removing the last filter does. The order and the grouping are choices of how the list shows, no filters: another order or grouping alone brings no "Zurücksetzen" and keeps the bar quiet, and "Zurücksetzen" keeps them.
- **No filter, no bar of its own.** While nothing is set, the bar stands in the head's row in one line that never wraps, as one quiet block at the row's end before the head's own end: "+ Filter", the quick filter, the count, then the order, the grouping and the display as their own controls, the order and the grouping in quiet words ("41 offen · Fällig ↑ · Nach Tag"). In the head it gives way first and takes only the room the head's start and end leave. First "+ Filter" becomes its symbol, then the end's parts leave from the last one on, and once the order, the grouping or the display has left, one menu "Ansicht" holds all three. Then the head's own buttons and people go into "…", then the other tabs into "Mehr", then the count. The quick filter leaves last: where it has no room, "Ansicht" goes into "…" first, and where even then it has none, the quick filter goes into "…" and "Ansicht" stays; the filter's symbol stays, a frequent deed. In a list pane of 480 to 560 px beside a detail the quick filter is an entry of "…" from the start, so the page the server sends shows the quick filter where the live page does. In "…" it keeps its state: a pressed chip is a ticked entry, a pressed link the entry of the open page. Only where the open tab or the primary action would have to give way otherwise are "Filter" and "Ansicht" the first entries of the head's "…". The open tab and the primary action never give way. On the phone the way into the filters is the funnel's symbol (named "Filter") at the end of its row, beside the head's own deeds. A head with tabs or a path has no room beside them: a bar that carries more than the filter (a count, a quick filter, the order or the display) takes the line under the head, "41 offen · Fällig ↑ … ⏷", the grouping waits in "Ansicht", and the order leaves into "Ansicht" where it has no room. A bar that is only the filter keeps its symbol in the head's row, before the head's own deeds, and adds no line. The first filter brings the bar under the head: the list moves down once, and nothing in the head moves.
- **A quick filter** (`quick`) is a pressable chip for a state that matters now, such as "● 2 fehlgeschlagen". It stands at the start of the bar's end, beside "+ Filter" while nothing is set, and stays on the phone.
- **A note about the list** (`note`) is a quiet line that is no filter, such as where a document's numbers come from. It follows the filters: in the head's row while nothing is set, after the statements once one is, cut with "…" where the row is short and gone where fewer than ten signs have room. The phone leaves it out. It holds words only; a link that belongs to it, such as "Vorlage bearbeiten", stands whole at the bar's `end`.
- **Nothing to filter.** While the list could not be loaded, or there is none to show (a folder the person may not read), `off` keeps the bar's place in the head without any control, so the head does not move when the list comes and the bar shows again.
- **A scope instead of a filter.** A field with `required` and `quiet: true` is the list's scope at that value, such as a space's active cards: no statement, and the count names it ("41 offen"). Another value is a filter like any other; its × returns to the scope.
- **Sort and group** stand in words in the status row: "⇅ Fällig ↑" and "Nach Status", each a menu with one choice. A grouping may bring its own head words (`head`, such as "Nach Tag" for "Termin"). A list that had a grouping of its own keeps its address: `groupParam` names the parameter (`groupBy`), and `groupDefault` is the grouping without one, with no grouping then written `groupBy=none`, so saved links, a reload and Back read the same.
- **On the phone** the bar is one line that never scrolls: the statements with their ×, then "+ Filter", the order, and "Ansicht" with the grouping and how the list shows. A tap on a statement opens the filter sheet at its field; removing the last statement hands the focus to the funnel's symbol. The bar measures again when a statement's words change, such as a name that comes after its code. Where the line is tight, "+ Filter" becomes its symbol first; one statement that still has no room shortens in its place, with its ×; where several statements still have no room, the filter count with the funnel ("Filter 3") stands in their place and opens the sheet with every field, its value, the order and the grouping, and "Zurücksetzen" and "9 Aufträge zeigen" at the foot. The count and the statements never stand side by side.
- **How the list shows** goes to `display` as menu sections, such as list or grid. On the desktop each section is a menu at the bar's end; on the phone the grouping and the display fold into one menu "Ansicht" at the end of the bar, beside the order, so no choice is lost.
- **A period of its own.** A `dateRange` or `timeRange` editor lists its presets, then "Von …" and "Bis …" with their values. Each opens a `DatePicker` beside the editor, like a submenu (ArrowRight opens it, Escape closes only it; to the left where the right has no room). A picked day applies at once; a point in time adds hour and minute and applies with "Übernehmen". A day that does not fit ("Von" after "Bis", an hour the clocks skip) says why under the calendar, which stays open. On the phone the calendar is the sheet's next step.
- **Values that load.** A `lookup` field opens `Lookup`: a search that waits 200 ms, aborts an older search, shows placeholder rows while it loads, and says "Erneut versuchen" when it fails. `Lookup` also works in a form.

The field kinds: `choice` (a listbox with ticks, counts with `counts: true`), `lookup`, `numberRange` ("Preis ab 500 €"), `dateRange` and `timeRange` ("Eingang letzte 30 Tage", read in the `timeZone` you pass, "UTC" by default), `bool` and `text`.

## Filter bar or a plain search?

### FilterBar

A standalone filter bar directly above a table shares the line below its column labels. When the table switches to phone rows, the line returns to the bar.

- People narrow a list by several fields: status, amount, a person.
- The state belongs in the address, shared by a link.
- Sort and grouping are choices people make.
- The line's own deeds ("+ Filter", the order, the grouping, how the list shows) are quiet words without a frame or a chevron; only the statements are chips.

### Search field

- One text is enough: a name, a number.
- `Input type="search"` in the head `Bar`; declare it as the query's `search`, so it lives in the address as well. Give it `name="q"` and `send={{ action, params, onSearch }}`: without JavaScript the field is a GET form and Enter loads the page with `q` and the rest of the address (`params`: the query's state without its search); where JavaScript runs, `onSearch` searches in place. Never wrap it in a `<form>` of your own, which breaks the head's rules, and never put it inside another `<form>`: forms do not nest, the browser drops the inner one. `describeV2` reports both.
- Press `/` outside a field or popup to focus the first visible search in a head or filter bar.
- Set `send.clearOnEscape` on a search input to clear and submit a nonempty field with Escape. The form keeps the other parameters. A second Escape sends nothing. The default leaves Escape to the host.
- No statements, no views.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`; the declaration comes from `@k2b/ui/v2/list-query`.

### defineListQuery

The one declaration of fields, search, sorts and groups, shared by the server (`parse`) and the island; labels are the app's final strings, keys and values are stable codes in the address.

### FilterBar

The active filters as statements, in `Pane status` above the `StatusRow`; it writes the address and calls `onChange`.

Inside an existing toolbar, use `variant="toolbar"`. The bar leaves the outer
frame and edge padding to its host. `quick` stands before the filters, `results`
uses the native shortening count, and `end` holds the host's view controls. On a
phone, those controls precede the named filter icon in DOM and visual order;
active filters mark the icon with a dot. The filter sheet and URL state are the
same as in the full bar.

For a search-led list, pass an `Input` in `search`, and field keys in `fields`
for buttons that stay present even before a value is chosen. A choice reads
"Kind: Invoice" and opens the same field editor as a statement. Unlisted active
fields remain statements. The editor of a changed required field offers Reset for
that field alone. Missing lookup values keep their warning in worded buttons.

On desktop, search is up to 420 px wide and 36 px high. The add button sits
beside it. A draft can stay there until it gets a value. Applied filters start
a row below the search and wrap between whole statements, even in a narrow pane.
Resetting these filters keeps the search text. The count stays at the end of
the search row where there is room.

Below 1024 px the search fills its own 44 px row. The funnel below opens the
filter sheet. `quick` stays available in either layout. Pass the current count
as `results`, including zero. Set `resultsState` to `"loading"` or `"error"`
while a count is unavailable. The sheet can still close in both cases.
If the list already shows a count in its status row, use `sheetResults`
instead of `results`. The count then labels the action in the sheet only.
Omit that value during a new search until its result arrives.

Use either `search` or `variant="toolbar"`. Keep a compact toolbar's search in its host.

```tsx
<FilterBar
  query={orderQuery}
  state={state()}
  onChange={change}
  fields={["kind", "status", "owner", "year", "place"]}
  search={<Input type="search" icon="search" label="Search orders" value={state().search ?? ""} onInput={changeSearch} />}
/>
```

The app's `changeSearch` uses `orderQuery.set(state(), "q", text)` and, when valid,
navigates with `orderQuery.serialize(next)` and loads the list. The bar owns the
layout and filter editors; the application owns loading the search results.

<Props of="FilterBar" />

### ListOrder

Use `icons` to keep the sort and grouping signs visible inside a quiet `FilterBar`. Without it, the bar decides whether to show them.

Use `grouping={false}` when the app offers the grouping in a control of its own, such as a board's columns. `ListOrder` then shows the sort alone.

The sort and the grouping in words, in `StatusRow filters`.

<Props of="ListOrder" />

### Lookup

Values that load while the person types, in a filter (the bar opens it) or in a form. An item may show its face (a person's avatar or a thing's mark) before its name, and an item that cannot be chosen stays in the list, dimmed, with the reason as its line (`unavailable`). While it is open it never gets lower: a narrower search keeps the room the longer list took, and its state (nothing matches, failed) stands in that room, so a dialog or a sheet around it stays where it is while the person types. The line about the limit ("Zeigt bis zu 8 Treffer …") shows only when a search filled the limit, so more may match.

<Props of="Lookup" />

## Not in v2 yet

Filters inside a column head and a free query builder (and, or, brackets). Until they ship, use the `FilterBar` with its fields and write `// k2b-ui gap: …` at that place.

## Do and don't

### Do

- Declare the list once with `defineListQuery` and import it on the server and in the island.
- Filter on the server, with your own access checks.
- Start the island's signal with what the server parsed.
- Pass `views` only when the app stores views.

### Don't

- Parse search parameters yourself or keep filter state outside the address.
- Build a row of filter `Chip`s or a filter `Popover` by hand.
- Expect `@k2b/ui` to filter rows or to store views.
- Put sort or grouping into a filter statement; they stand in `ListOrder`.

## Next

[Record and detail](/en/ui/v2/record-and-detail)
