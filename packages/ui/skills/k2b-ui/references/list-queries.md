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
3. **Show** the bar in `Pane controls`. For a searchable list, use
   `FilterBar` with `search` and `statements="below"`. Sort from the
   table headers. Put grouping and view choices at the end of the bar.
   `ListOrder` and `FilterBar` replace the current address by default.
   For server-backed changes use `history="manual"` on both controls.
   Load in `onChange`, commit the address when the rows arrive and handle
   Back and Forward in the island. Use `history="push"` only when each edit
   should have a history entry.

## Search above a list or table

Put `FilterBar` in `Pane controls`, with or without a `search`. The pane draws
it directly above the table, below everything else. Every pane has this order:

| Order | Content | Where |
| --- | --- | --- |
| 1 | tabs and actions, then one state of the whole list | `Pane head`, `Pane status` |
| 2 | `Pending`, a `Notice`, figures, charts, the heading of the list | `Pane above` |
| 3 | search and filters | `Pane controls` |
| 4 | the table or list, or what replaces it | `children` |

```tsx
<Pane
  head={<Bar start={<Tabs label="Views" items={views} />} />}
  above={<Figures label="Open orders" value={open()} />}
  controls={<FilterBar statements="below" search={search} query={query} state={state()} onChange={change} />}
>
  <Table label="Orders" rows={rows()} columns={columns} />
</Pane>
```

Nothing stands between the search and the table: no count, no sort control,
no notice and no heading. Put them in `above`. The pane draws everything where
you put it, so the `children` begin with the table, and `controls` holds the bar
alone.

A filter often changes the figures above it, such as a period. Once a word or a
filter changes, the pane keeps the room above the bar, so neither the bar nor
the first row moves when a figure gets shorter or goes. A chart without data
can go, because its room stays. When the list says that nothing matches, do not
say it again above the bar. Give each figure its room before its value is there,
also while it loads and after it failed.

A list that offers a search alone uses a query with `fields: {}`. The bar then
shows no "+ Filter".

A view whose filters change several tables, or only figures and charts, keeps
its bar in `Pane status`, above all of them.

`Pane` does the scrolling, so set nothing for it:

- Rows 2 and 3 scroll away with the list while the search is empty. The column
  headings stay in view.
- A word or a filter keeps the search in view, above the headings. So does the
  focus in the search, or an open menu or sheet of its filters. No row moves
  when this begins or ends. Later the search leaves with the next scroll.
- A word leads to the first row, a filter keeps the place.
- The preset in `base` counts as empty until a person changes it. Clearing it
  counts as a filter. Sort and group never count, because they leave no row out.
- Late or changing content in `above` never moves the search while somebody
  uses it, and never moves the rows somebody reads.

Put a failure that replaces the list in `children`, and the failure of a figure
in `above`: the search and the table work without it. `HeadSearch` stays in the
head.

Keep the search field prominent on phones.
See [spacing](look.md#6-two-line-weights). While inactive show only a named
funnel icon. Omit plus signs, button text and empty filter rows. The first active condition
opens a row of removable statements and Reset. Only that row wraps.
Clearing the last condition removes it.
A calendar offers its filters in `TimeCalendar headControls` instead. There
`FilterBar statements="only"` shows what is set, in a row above the calendar.
`choiceWords(field, values, locale)` gives the menu the same shortened words.

Show the count on the active tab or the [sidebar entry](rules.md#numbers-above-a-list).
Where neither has it, use `results` or a short count in `quick`.
Show it once. Omit unknown counts. Pass `sheetResults` when another part
already gives the count. Include zero. Use `resultsState` to suppress stale
numbers during loading or failure.
For no matches follow [screen states](rules.md#before-building-a-screen).

The available bar width determines the layout from first paint. At 768 px
and above, the end of the line holds order, grouping and view choices.
Below 768 px, including a narrow pane on a wide screen, the funnel opens
the view sheet. The sheet reads ordering and grouping from the query.
Pass other choices such as layout and period in `display`. Content in
`end` only appears on a wide line. Keep unrelated page actions in the head.

Provide sortable links and a server-readable GET path for essential
filters. Enhance both in the island. Create
`const order = tableOrder({ query, state, href, onChange: change })`
once. Put `sort: order.by("amount")` on the column. Its direction takes
precedence. Use `Table.sort` only for a separate manual indicator. When
the headers cover all sorts, `ListOrder sort={false}` keeps grouping.
Use `sort="icon"` beside a tile switch for a view without column titles.
Preserve filters, grouping, confirmed order and eligible selection across table and tile views. Keep group keys and totals stable across pages.

Only a pending sort within the same result scope and permissions may
keep the confirmed rows. Track the requested sort separately. Commit
the new order only on success. Give `tableOrder` the pending sort as `pending: () => request()?.sort`.
After 200 ms only the pressed arrow signals progress. Accept only the
latest response, clear the request on failure and offer a retry. Use
`loading` for the initial fetch. Drop old rows immediately when the
result set or read permissions change.

For a table people often regroup, put `ListOrder sort={false}` in
`FilterBar quick` with `statements="below"`. A single button shows the
current group or invites the reader to group the list. Below 768 px,
the button keeps its icon and accessible name next to the funnel.
A quick filter in `quick` is in sight there at every width: the search field
gets shorter first, then its words are cut with “…”. In every other form
of the bar it can be hidden, depending on the width of the window, so use
this one when it must stay in sight on a phone.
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
Provide a GET form for essential filters outside this enhanced example. For an embedded toolbar, use
`variant="toolbar"` and supply search outside it. Set `compact={split()}`
when the host narrows the toolbar on a wide screen. The filter icon follows
`end` and marks active filters with a dot. To pin fields before they have
values, pass `fields` directly to `FilterBar` alongside `search`. Omit `statements`.

The text in the search field belongs to the person. An answer, also a late one,
never changes it and never moves the focus or the caret. Drop an answer whose
query is no longer the current one.

## Field kinds

| Kind | Statement | Editor |
| --- | --- | --- |
| `choice` | "Status is Received or Checked" | listbox with checks (one tick with `multiple: false`), counts with `counts: true` |
| `lookup` | "Supplier is local" | `Lookup`: search, 200 ms wait, abort, placeholders, empty, failed with retry |
| `numberRange` | "Price from 500 €", "500 € to 2,000 €" | presets and two fields, applied on Enter or leaving the field |
| `dateRange` | "Received last 30 days" | Presets, calendar, and two dates in the shared period panel. Apply commits the draft. |
| `timeRange` | "Start last 15 minutes" | Presets and a `DatePicker` for each bound, with hour and minute. Apply confirms the time. |
| `bool` | "2FA is off" | yes or no |
| `text` | "Request-ID is 7f3a9c" | one field |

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
- A field accepts an open start or end by default. A standalone
  picker requires `openEnded` for those values. `maxDays` requires both dates
  and counts them inclusively. Never combine it with `openEnded: true`.
  `max` accepts a date or `"today"`.

## Rules

- Keep one confirmed filter state from the parsed address. Commit it
  with the result. Use the query declaration for parsing and the bar
  for controls. Keep a pending request separate.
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
  menu ("Appointment"), `head` gives the head's words ("By day"; "By {label}"
  without it). A list that had a grouping of its own keeps its address:
  `groupParam` names its parameter (`groupBy`, `group` by default), and
  `groupDefault` is the grouping without a parameter, no grouping then being
  `groupBy=none`. Saved links, a reload and Back read the same grouping.
