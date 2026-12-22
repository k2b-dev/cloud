---
thumbnail: filtered-table
---

# Filter, sort, group

Search, filters, order and grouping share one query. A link, reload or history step restores the same rows.

## A table people filter

The two starting filters match three of 34 orders. Remove both to see the full list, search for “Winter”, or select several rows to calculate their sum. Switch to Three columns and hide the active sort column to see how to bring it back. Pending adds work above the table.

<Example recipe="filtered-table" height="520" default="Filtered" />

## Invoices in a period

Choose a preset and watch the total when you press Apply. In Column, try
opening the filter beside the date heading, then edit the same period in
the filter bar. Report uses a custom button and limits the span to 92 days.

<Example recipe="period-picker" height="680" default="Invoices" />

## A folder: two rows above list and detail

In this file browser, search opens from a button in the header. The second row contains the filters, count and view choices. Selecting files replaces that row with `StatusRow selection` at the same height. Try the picture grid, then select three photos. For a list with a visible search field, use the layout in the orders example above.

<Example recipe="files" height="720" default="List" />

## Cloud shows, the app filters

`@k2b/ui` gives the frontend and the types: the declaration, the bar, the editors and the address. It filters nothing and stores nothing.

- **The server filters.** It reads the address with `query.parse(searchParams)`, queries its own data with its own access checks, and renders the first picture from that state. It also resolves the names of lookup codes.
- **The island keeps one signal** that mirrors the address. It starts with the state the server parsed and is set in `onChange`, where the app loads its rows again. Never parse search parameters yourself, keep filter values the address does not hold, or build filter chips by hand.
- **Views live where the app decides.** Pass zero, one or more `ViewStore`s to `FilterBar views`: `device` as a cookie the server reads, `person` and `app` in the app's own table. Without stores there is no saving. Load the views on the server and give them to the head's `Tabs`; `viewIcon(scope)` gives a saved view's tab its symbol.
- **The address has a limit.** A value or a sort that would make the query longer than 2,000 characters is offered locked, with one hint under the list. A value the address cannot hold is refused at its field, and nothing is written.

## What the person sees

- **Statements.** Each filter is a sentence in the app's tint: "Status ist Eingegangen oder Geprüft", "und", "Preis ab 500 €". More than three values read "A, B oder 2 weitere". Pressing the words opens the field's editor; the small × removes the filter, and the focus moves to the next statement.
- **Filter** opens the fields with common ones first. A field without a value stays a draft until the person confirms it.
- **Two rows when needed.** With `statements="below"`, the list starts directly below the search row until a condition is active. The filter button stays beside the input.
- **A quick filter** (`quick`) is a pressable chip for a state that matters now, such as "● 2 fehlgeschlagen". It stands at the start of the bar's end, beside "+ Filter" while nothing is set, and stays on the phone.
- **A note about the list** (`note`) is a quiet line that is no filter, such as where a document's numbers come from. It follows the filters: in the head's row while nothing is set, after the statements once one is, cut with "…" where the row is short and gone where fewer than ten signs have room. The phone leaves it out. It holds words only; a link that belongs to it, such as "Vorlage bearbeiten", stands whole at the bar's `end`.
- **Nothing to filter.** While the list could not be loaded, or there is none to show (a folder the person may not read), `off` keeps the bar's place in the head without any control, so the head does not move when the list comes and the bar shows again.
- **A scope instead of a filter.** A field with `required` and `quiet: true` is the list's scope at that value, such as a space's active cards: no statement, and the count names it ("41 offen"). Another value is a filter like any other; its × returns to the scope.
- **Sort and group.** A sortable heading shows the available action. The active heading shows its direction. Use `ListOrder` for grouping and for lists without sortable headings.
- **On a narrow pane** the view sheet offers the same choices. Conditions and Reset stay visible below the search field.
- **View choices** go in `display`. Each section declares its available options, current value and change handler.
- **Calendar days.** A `dateRange` opens a period panel with presets, a calendar and two editable dates. Apply confirms the draft. The phone shows one month in a sheet.
- **Points in time.** A `timeRange` keeps a separate `DatePicker` for each bound, with an hour and a minute. ArrowRight opens it, Escape closes it. A time that the clocks skip shows an error under the calendar.
- **Values that load.** A `lookup` field opens `Lookup`: a search that waits 200 ms, aborts an older search, shows placeholder rows while it loads, and says "Erneut versuchen" when it fails. `Lookup` also works in a form.

The field kinds: `choice` (a listbox with ticks, counts with `counts: true`), `lookup`, `numberRange` ("Preis ab 500 €"), `dateRange` and `timeRange` ("Eingang letzte 30 Tage", read in the `timeZone` you pass, "UTC" by default), `bool` and `text`.

## Filter bar or a plain search?

### FilterBar

A standalone filter bar directly above a table shares the line below its column labels. When the table switches to phone rows, the line returns to the bar.

- People narrow a list by several fields: status, amount, a person.
- The state belongs in the address, shared by a link.
- Sort and grouping are choices people make.
- Keep the controls quiet and place a count on the tab for the current view.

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

The bar shows active filters as statements in `Pane status`. By default it
replaces the current history entry and calls `onChange`. For remote results
set `history="manual"` on both `FilterBar` and `ListOrder`. The island then
owns the address, Back and Forward. Commit the new address when the rows
arrive and offer a retry on failure. Use `history="push"` to keep distinct
local edits in history.

For a toolbar that already provides its own layout without a search field, use `variant="toolbar"`. The bar leaves the outer
frame and edge padding to its host. `quick` stands before the filters. On desktop,
`results` stays visible with active filters and shortens to fit. `end` holds the
host's view controls. On a phone the
named filter icon follows those controls. A dot marks active filters.

In a narrow pane on a wide screen use `variant="toolbar" compact={split()}`.
The toolbar keeps `quick` and `end` and uses the same filter icon as on a
phone. The icon opens the filters in a dialog on desktop and a sheet on the
phone. Changing the split keeps the chosen filters and their address.

Use `FilterBar search={…} statements="below"` in `Pane status`. Search and
the funnel stay together below the tabs. Put the count on the active tab.
The first condition opens a second row with removable statements and Reset.
With many conditions only this row wraps. Clearing the last one removes
the row. Set `results` to a localized label for the sheet, including zero.
Use `resultsState` to suppress stale numbers during loading or failure.

When a pane also needs a summary, put a `StatusRow` in the same status
slot. The summary sits above the search line at every width, aligned
with a neighbouring detail header. Use `sheetResults` if the summary
already gives the count.

The available bar width determines the layout from first paint. At 768 px
and above, the end of the line holds order, grouping and view choices.
Below 768 px, including a narrow pane on a wide screen, the funnel opens
the view sheet. The sheet reads ordering and grouping from the query.
Pass other choices such as layout and period in `display`. Content in
`end` only appears on a wide line. Keep unrelated page actions in the head.

Sort a table from the column titles. Create
`const order = tableOrder({ query: orderQuery, state, onChange: change })`
once. Use `sort: order.by("amount")` on the corresponding column.
Use `sort="icon"` beside a tile switch for a view without column titles.
Switching the view preserves the same sort, grouping, and filter state.

For a table people often regroup, put `ListOrder sort={false}` in
`FilterBar quick` with `statements="below"`. A single button shows the
current group or invites the reader to group the list. Below 768 px,
the button keeps its icon and accessible name next to the funnel.
For a short result count, put the count and `ListOrder` in one `Inline`.
If the tabs already show the count, keep it in the tabs.

```tsx
<FilterBar
  statements="below"
  history="manual"
  query={orderQuery}
  state={state()}
  onChange={change}
  search={
    <Input
      type="search" icon="search" label="Search orders" name="q"
      value={state().search ?? ""} onInput={changeSearch}
    />
  }
  quick={
    <ListOrder
      history="manual" query={orderQuery} state={state()} onChange={change}
      sort={false}
    />
  }
  end={<ColumnMenu layout={layout} />}
  sheetResults={resultLabel()}
  resultsState={error() ? "error" : loading() ? "loading" : undefined}
/>
```

`changeSearch` calls `orderQuery.set(state(), "q", text)` and passes a
valid result to the same `change` handler as a filter edit. The service
applies the query. A screen with pinned filter buttons can instead supply
`fields` alongside `search`. In that layout listed fields stay visible
before a value is chosen. Use only one of `fields` and `statements="below"`.
`variant="toolbar"` leaves search to the host.

<Props of="FilterBar" />

### PeriodPicker

Use the filter pill on its own when a screen has one period and no list
query. The caller holds a `PeriodValue` from `@k2b/ui/v2/list-query`. Supply
`onRemove` to offer the ×. A single press on a preset changes the draft.
Apply, Enter on a preset or a double click on a preset commits the choice.
Escape discards the draft.

Choose a month title to jump to another month. Use the arrow keys to move,
Page Up or Page Down to change years, Enter to choose and Escape to return
to the days. The calendar shows two months on a wide screen.

<Props of="PeriodPicker" />

### PeriodPanel

Use `trigger={(Trigger) => <Trigger>{label()}</Trigger>}` for a report or
another custom button. The supplied button anchors the panel and takes
focus again when it closes. Use `open` together with `onOpenChange` to
control the panel or the pill.

Give each `PeriodPreset` a stable `value` and a localized `label`. Standard
codes such as `this-month` already resolve to dates. For an application
period, supply `resolve(today)` returning inclusive `from` and `to` dates
in `YYYY-MM-DD` form. An address keeps the preset code. A code without
calendar dates, such as `never`, cannot satisfy a day limit.

- Set `max` to a calendar date or `"today"`. Give the server and island the
  same `now` and `timeZone` (UTC by default). A preset ends at the last
  allowed day if its calendar unit extends beyond that date.
- With `openEnded`, clearing the end yields `2026-11-01..` and clearing
  the start yields `..2026-11-30`. One date must remain. The standalone
  components require both dates by default. A `field.dateRange` accepts
  either open end by default to preserve existing links.
- `maxDays` counts both dates and requires both. Combining it with
  `openEnded: true` is an error. The query checks the same limits on
  incoming links and changes.

<Props of="PeriodPanel" />

### A filter in a column heading

Give the bar and the table the same query, state, and change handler.
`filter` names a `dateRange` field. The column ID can be different. The
heading keeps separate controls for filtering, sorting, and resizing.

```tsx
const filters = tableFilters({ query, state, onChange: change });
const order = tableOrder({ query, state, onChange: change });
const columns: Column<Invoice>[] = [
  { id: "number", title: t.number, cell: row => row.number, rest: true },
  { id: "date", title: t.issued, cell: row => row.date, filter: "issued", sort: order.by("date") },
];

<Pane
  label={t.invoices}
  status={<FilterBar query={query} state={state()} onChange={change} history="manual" />}
>
  <Table label={t.invoices} columns={columns} rows={rows()} filters={filters} />
</Pane>
```

In this example `change` owns the address and the result. Restore both on
Back and Forward. An active filter stays visible in the bar even if its
column disappears.

On the server, call `resolvePeriod(state.filters.issued, query.fields.issued)`
from `@k2b/ui/v2/list-query` to get the same inclusive dates. For an absent
filter or a code without calendar dates the result is `undefined`. Handle
codes like `never` in the application. An invalid period throws a `RangeError`.

For report arrows, call `stepPeriod(value, -1, query.fields.issued)` for the
previous period and use `1` for the next. Whole months follow the calendar.
Other ranges move by their day count. An exact match restores the preset
code. Disable the arrow when the result is `undefined`, for example at the
last allowed day or when one end is open.

### ListOrder

Use `icons` to keep the sort and grouping signs visible inside a quiet `FilterBar`. Without it, the bar decides whether to show them.

Use `grouping={false}` when the app offers the grouping in a control of its own, such as a board's columns. `ListOrder` then shows the sort alone.

A list without clickable column titles can put the order and grouping in `FilterBar end` or `StatusRow filters`.

<Props of="ListOrder" />

### Lookup

Values that load while the person types, in a filter (the bar opens it) or in a form. An item may show its face (a person's avatar or a thing's mark) before its name, and an item that cannot be chosen stays in the list, dimmed, with the reason as its line (`unavailable`). While it is open it never gets lower: a narrower search keeps the room the longer list took, and its state (nothing matches, failed) stands in that room, so a dialog or a sheet around it stays where it is while the person types. The line about the limit ("Zeigt bis zu 8 Treffer …") shows only when a search filled the limit, so more may match.

<Props of="Lookup" />

## Not in v2 yet

Other field types in column headings and a free query builder (and, or, brackets). Use the `FilterBar` with its fields for these.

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
- Turn sorting or grouping into a filter condition.

## Next

[States and notices](/en/ui/v2/states-and-notices)
