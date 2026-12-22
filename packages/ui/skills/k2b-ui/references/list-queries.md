# List queries: filter, sort, group

For a bounded list, see `recipes/filtered-table.tsx`. For paged results
with shared selection and group links, see `recipes/article-table.tsx`.
`recipes/receipt-table.tsx` shows totals across pages without tabs.

## The three parts

1. **Declare** the list once with `defineListQuery` from
   `@k2b/ui/v2/list-query`, in a module the server and the island both
   import. Every field, value, sort and group is declared; labels are the
   app's final strings, keys and values are stable codes in the address.
2. **Read** the address on the server with `query.parse(searchParams)`, query
   your own data with your own access checks, and render the first picture
   from that state. Resolve the names of lookup codes there too.
3. **Show** the controls in `Pane status`. For a searchable list, use
   `FilterBar` with `search` and `statements="below"`. Sort from the
   table headers. Put grouping and view choices at the end of the bar.
   `ListOrder` and `FilterBar` replace the current address by default.
   For server-backed changes use `history="manual"` on both controls.
   Load in `onChange`, commit the address when the rows arrive and handle
   Back and Forward in the island. Use `history="push"` only when each edit
   should have a history entry.

## Search above a list or table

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

Sort a table from the column titles. Create `const order = tableOrder({ query, state, onChange: change })`
once. Use `sort: order.by("amount")` on the corresponding column.
The target and active direction follow the query even after a column is hidden.
Pass `href` to `tableOrder` for real links. When
the headers cover all sorts, `ListOrder sort={false}` keeps grouping.
Use `sort="icon"` beside a tile switch for a view without column titles.
Switching the view preserves the same sort, grouping, and filter state.

During a server sort, keep the table mounted with its confirmed `state`
and rows. Give `tableOrder` the requested order as `pending: () => request()?.sort`.
After 200 ms only the pressed arrow signals progress. Accept only the
latest response, clear the request on failure and offer a retry. Use
`loading` for the initial fetch. Drop old rows immediately when the
result set or read permissions change.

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

The sample hands navigation to the application. `changeSearch` calls
`orderQuery.set(state(), "q", text)` and passes a valid result to `change`.
Load the rows, commit the address and handle history with the same mechanism
as the screen's other query changes. For an embedded toolbar, use
`variant="toolbar"` and supply search outside it. Set `compact={split()}`
when the host narrows the toolbar on a wide screen. The filter icon follows
`end` and marks active filters with a dot. To pin fields before they have
values, give `search` a `fields` list and omit `statements`.

## Field kinds

| Kind | Statement | Editor |
| --- | --- | --- |
| `choice` | "Status ist Eingegangen oder Geprüft" | listbox with checks (one tick with `multiple: false`), counts with `counts: true` |
| `lookup` | "Lieferant ist Beispiel GmbH" | `Lookup`: search, 200 ms wait, abort, placeholders, empty, failed with retry |
| `numberRange` | "Preis ab 500 €", "500 € bis 2.000 €" | presets and two fields, applied on Enter or leaving the field |
| `dateRange` | "Eingang letzte 30 Tage" | Presets, calendar, and two dates in the shared period panel. Apply commits the draft. |
| `timeRange` | "Start letzte 15 Minuten" | Presets and a `DatePicker` for each bound, with hour and minute. Apply confirms the time. |
| `bool` | "2FA ist aus" | yes or no |
| `text` | "Request-ID ist 7f3a9c" | one field |

A field with `required` (a log's time range) is framed like a field and has
no × at its default; changed, it is tinted and × returns it to the default.

## Periods

Use the [invoice recipe](../recipes/period-picker.tsx) for a date filter.
Declare `issued: field.dateRange({ label, presets, max: "today", timeZone, now })`
once. To open it from a column heading too, set `filter: "issued"` on the
column and pass `filters={tableFilters({ query, state, onChange })}` to
`Table`. Keep `FilterBar history="manual"` on the same query. Update the
address and results together in `onChange`. The button remains separate
from sorting and resizing. The bar still works when the column is hidden.

- Use `PeriodPicker` for a single pill outside a list. For a different
  button, use `PeriodPanel` with `trigger={Trigger => <Trigger>{label()}</Trigger>}`.
  Both take `value`, `onChange` and optional `onRemove`. Use `open` together
  with `onOpenChange` for a controlled panel.
- Import `PeriodValue` and `PeriodPreset` from `@k2b/ui/v2/list-query`. A
  preset keeps its code in the address. Give custom presets
  `resolve(today)` for the calendar. Return inclusive `from` and `to` dates
  as `YYYY-MM-DD`. Pass the same `now` and `timeZone` on both renders.
- Use `resolvePeriod(state.filters.issued, query.fields.issued)` from the
  same module for server filtering. Handle codes without dates separately.
- For report arrows, call `stepPeriod(value, direction, query.fields.issued)`
  with `-1` or `1`. Whole months move by calendar month. Disable an arrow
  when the period has no allowed neighbour and the result is `undefined`.
  An invalid value throws a `RangeError`.
- A field accepts `2026-11-01..` and `..2026-11-30` by default. A standalone
  picker requires `openEnded` for those values. `maxDays` requires both dates
  and counts them inclusively. Never combine it with `openEnded: true`.
  `max` accepts a date or `"today"`.

## Rules

- The island keeps one signal that mirrors the address: it starts with the
  state the server parsed and is set in `onChange`. That is the only filter
  state; never parse search parameters yourself, keep filter values the
  address does not hold, or build a row of filter `Chip`s or a filter
  `Popover`. One declaration, one bar.
- `names` are per field (`{ supplier: [...] }`): two lookups may use the same
  code for different things.
- `timeZone` (default "UTC") is the zone points in time are read and entered
  in. Give the person's zone, the same on the server and in the island.
  Around a change of the clocks an unchanged bound keeps its instant, a typed
  time that occurs twice means its first occurrence, a skipped one is refused
  at its calendar.
- `views.current` carries the query the view holds: renaming keeps it,
  updating replaces it with the state shown.
- `@k2b/ui` filters nothing and stores nothing. The server filters; saved
  views live where the app decides: pass `ViewStore`s (`device` as a cookie,
  `person` and `app` in the app's own table) through `FilterBar views`, or
  none, and there is no saving.
- Load views on the server and give them to the head's `Tabs`;
  `viewIcon(scope)` gives a saved view's tab its symbol.
- A value the address cannot hold is refused at its field; nothing is
  written.
- A grouping is `group: { key: { label, head? } }`: `label` names it in the
  menu ("Termin"), `head` gives the head's words ("Nach Tag"; "Nach {label}"
  without it). A list that had a grouping of its own keeps its address:
  `groupParam` names its parameter (`groupBy`, `group` by default), and
  `groupDefault` is the grouping without a parameter, no grouping then being
  `groupBy=none`. Saved links, a reload and Back read the same grouping.
