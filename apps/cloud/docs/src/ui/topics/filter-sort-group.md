---
thumbnail: filtered-table
---

# Filter, sort, group

Search, filters, order and grouping share one query. A link, reload or history step restores the same rows.

## A table people filter

The two starting filters match three of 34 orders. Remove both to see the full list, search for “Winter”, or select several rows to calculate their sum. Switch to Three columns and hide the active sort column to see how to bring it back. Pending adds work above the search: press a tile to filter by it, and press it again to clear the filter.

<Example recipe="filtered-table" height="520" default="Filtered" />

## Invoices in a period

Choose a preset and watch the rows when you press Apply. In Column, try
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

- **Statements.** Each filter is a sentence in the app's tint: "Status is Received or Checked", "and", "Price from €500". More than three values read "A, B or 2 more". Pressing the words opens the field's editor; the small × removes the filter, and the focus moves to the next statement.
- **Filter** opens the fields with common ones first. A field without a value stays a draft until the person confirms it.
- **Two rows when needed.** With `statements="below"`, the list starts directly below the search row until a condition is active. The filter button stays beside the input. A query without `fields` shows the search alone.
- **A quick filter** (`quick`) is a pressable chip for a state that matters now, such as "● 2 failed". To keep it in sight on a phone, see [FilterBar](#filterbar).
- **A note about the list** (`note`) is a quiet line that is no filter, such as where a document's numbers come from. It follows the filters: in the head's row while nothing is set, after the statements once one is, cut with "…" where the row is short and gone where fewer than ten signs have room. The phone leaves it out. It holds words only; a link that belongs to it, such as "Edit template", stands whole at the bar's `end`.
- **Nothing to filter.** While the list could not be loaded, or there is none to show (a folder the person may not read), `off` keeps the bar's place in the head without any control, so the head does not move when the list comes and the bar shows again.
- **A scope instead of a filter.** A field with `required` and `quiet: true` is the list's scope at that value, such as a space's active cards: no statement, and the count names it ("41 open"). Another value is a filter like any other; its × returns to the scope.
- **Sort and group.** A sortable heading shows the available action. The active heading shows its direction. Use `ListOrder` for grouping and for lists without sortable headings.
- **On a narrow pane** the view sheet offers the same choices. Conditions and Reset stay visible below the search field.
- **View choices** go in `display`. Each section declares its available options, current value and change handler.
- **Calendar days.** A `dateRange` opens a period panel with presets, a calendar and two editable dates. Apply confirms the draft. The phone shows one month in a sheet.
- **Points in time.** A `timeRange` keeps a separate `DatePicker` for each bound, with an hour and a minute. ArrowRight opens it, Escape closes it. A time that the clocks skip shows an error under the calendar.
- **Values that load.** A `lookup` field opens `Lookup`: a search that waits 200 ms, aborts an older search, shows placeholder rows while it loads, and says "Try again" when it fails.

The field kinds: `choice` (a listbox with ticks, counts with `counts: true`), `lookup`, `numberRange` ("Price from €500"), `dateRange` and `timeRange` ("Received last 30 days", read in the `timeZone` you pass, "UTC" by default), `bool` and `text`.

## Filter bar or a plain search?

### FilterBar

A standalone filter bar directly above a table shares the line below its column labels. When the table switches to phone rows, the line returns to the bar.

- People narrow a list by several fields: status, amount, a person.
- The state belongs in the address, shared by a link.
- Sort and grouping are choices people make.
- Keep the controls quiet and place a count on the tab for the current view.

#### The search above its table

A page shows its tabs first, then notices, figures and charts, then the search with its filters, then the rows. Hand the `FilterBar` to `controls` of the [`Pane`](/en/ui/v2/frame/pane), with or without a search. The pane draws it directly above the rows:

```tsx
<Pane
  head={<Bar start={<Tabs label="Views" items={views} />} />}
  above={<Figures label="Open orders" value={open()} />}
  controls={<FilterBar statements="below" search={search} query={orderQuery} state={state()} onChange={change} />}
>
  <Table label="Orders" rows={rows()} columns={columns} />
</Pane>
```

Nothing stands between the search and the column headings: no count, no sort control, no notice and no heading. Hand such parts to `above`, or to `status` for a `StatusRow`. The pane draws everything where you put it, so the content begins with the list.

A filter can change the figures above it, such as a period. Once a word or a filter changes, the pane keeps the room above the search, so the search and the first row stay where they are when a figure gets shorter or goes. The room closes when nobody sees it: after the person has scrolled past it. A chart without data can go, because its room stays. When the list says that nothing matches, do not say it again above the search. Give each figure its room before its value is there, also while it loads and after it failed. What replaces the list, such as its own failure, belongs in the content.

A view whose filters change several tables, or only figures and charts, has no single list. Put its `FilterBar` into `status`, above all of them.

`Pane` decides what stays in view. You set nothing for it:

- **Nothing set.** The tiles, the notices, the figures and the empty search scroll away with the rows. The column headings stay.
- **A word or a filter.** The search and the filters stay in view above the headings. A word leads to the first row, and a filter keeps the place: no row moves when a filter is set or removed further down in the list.
- **In use.** The search also stays while it has the focus, or while a menu or the sheet of its filters is open. Later it leaves with the next scroll. Press `/` to reach it from anywhere in the list.
- **A preset.** The filters in `base` count as empty until the person changes them. Order and grouping never count, because they leave no row out.
- **Late parts.** Tiles and figures that arrive, change or leave never move the search while somebody uses it.

A bar without a search follows the same rules. A search in a head stays with the head.

### Search field

- One text is enough: a name, a number.
- `Input type="search"` in the head `Bar`; declare it as the query's `search`, so it lives in the address as well. Give it `name="q"` and `send={{ action, params, onSearch }}`: without JavaScript the field is a GET form and Enter loads the page with `q` and the rest of the address (`params`: the query's state without its search); where JavaScript runs, `onSearch` searches in place. Never wrap it in a `<form>` of your own, which breaks the head's rules, and never put it inside another `<form>`: forms do not nest, the browser drops the inner one. `describeV2` reports both.
- Press `/` outside a field or popup to focus the first visible search in a head or filter bar.
- Set `send.clearOnEscape` on a search input to clear and submit a nonempty field with Escape. The form keeps the other parameters. A second Escape sends nothing. The default leaves Escape to the host.
- No statements, no views.

## Parts

Each part in one line. Props are generated from the types of `@k2b/ui/v2`; the declaration comes from `@k2b/ui/v2/list-query`.

### defineListQuery

`defineListQuery` describes once what people can do with a list: its fields, its search, its orders and its groups. Import the result on the server and in the island. The server reads the address with it, and [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar), [`ListOrder`](/en/ui/v2/filter-sort-group/list-order) and `tableOrder` draw their controls from it.

```tsx
export const orderQuery = defineListQuery({
  key: "orders",
  fields: {
    status: field.choice({ label: "Status", options: statuses, common: true }),
    amount: field.numberRange({ label: "Amount", unit: "€" }),
    issued: field.dateRange({ label: "Issued", presets }),
  },
  search: { label: "Order or customer" },
  sort: {
    options: { due: { label: "Due" }, amount: { label: "Amount" } },
    default: { field: "due", direction: "asc" },
  },
  group: { customer: { label: "Customer" } },
});

// Server
const { state } = orderQuery.parse(url.searchParams);
```

It filters nothing. Read `state` in your service and query your data with it.

#### Details

- **Names.** The keys and values appear in the address, so keep them stable. Labels are the final text people see.
- **Wrong addresses.** `parse` never throws. It drops what it does not know and lists it in `issues`.
- **Change the state.** Use `set(state, key, value)`, `clear(state, key)` and `reset()`. The keys `"q"`, `"sort"` and `"group"` stand for the search, the order and the grouping. `set` returns `undefined` when the value is not allowed or the address would be too long. Offer no link or button then.
- **Write the address.** `serialize(state, base)` returns the parameters. It keeps parameters in `base` that belong to other parts of the page. Name those in `pageParams`.

### FilterBar

Use a `FilterBar` when people narrow a list by several fields. It shows every active filter as a short sentence that opens its editor. For one search field, an [`Input`](/en/ui/v2/forms-and-input/input) with `type="search"` is enough.

- Put it into `controls` of the [`Pane`](/en/ui/v2/frame/pane). [The search above its table](/en/ui/v2/filter-sort-group#the-search-above-its-table) says what stands where.
- Give it the `query` from [`defineListQuery`](/en/ui/v2/filter-sort-group#definelistquery) and the current `state`. Load the rows in `onChange`.
- When the rows come from the server, set `history="manual"`, here and on `ListOrder`. Your code then writes the address once the new rows are there, and handles Back and Forward.

**Four layouts**

- By default the bar shows the filters, then “+ Filter”.
- With `search` and `statements="below"`, the search field and the filter button share one line. Active filters get a line of their own below it.
- With `search` and `fields`, the named fields are always visible as buttons. Use either `fields` or `statements="below"`.
- With `statements="only"`, the bar shows only the filters that are set, “Reset” and the number of results. Use it when the page offers its filters elsewhere, such as in the [`headControls` of a `TimeCalendar`](/en/ui/v2/content/time-calendar).

#### Details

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
    <ListOrder history="manual" query={orderQuery} state={state()} onChange={change} sort={false} />
  }
  end={<ColumnMenu layout={layout} />}
  sheetResults={resultLabel()}
  resultsState={error() ? "error" : loading() ? "loading" : undefined}
/>
```

`changeSearch` calls `orderQuery.set(state(), "q", text)` and passes the result to `change`, like any other filter.

- **History.** Without `history`, each change replaces the current entry in the browser history. `"push"` adds one, so Back undoes the last filter.
- **Narrow panes.** Below 768 px of its own width, the bar shows a filter button that opens everything in one place, including the order and the grouping. `end` is not shown there. Pass choices such as the layout or the period as `display`, so they appear there as well.
- **Number of results.** `results` is a finished text such as “12 orders”, also for zero. If the number is already [on a tab or in the sidebar](/en/ui/v2/rules#numbers), use `sheetResults` instead. Set `resultsState` while rows load or after an error, so no old number is shown. With `statements="below"` the bar shows no number outside the sheet behind the filter button, so this state is not visible in the bar either. Let the list show that new rows are loading, with `loading` on its [`Table`](/en/ui/v2/lists-and-tables/table) and on its [`StatusRow`](/en/ui/v2/lists-and-tables/status-row).
- **Quick filter.** `quick` is for one filter that matters now, such as a pressable [`Chip`](/en/ui/v2/identity/chip) “2 failed”. With `search` and `statements="below"` it is in sight at every width. In every other layout it can be hidden, depending on the width of the window, so use this one when it must stay in sight on a phone. Where it stands:
  - With `search` and `statements="below"`, in the search line. Below 768 px of the bar's own width it follows the filter button. There the search field gets shorter first, then the words of the quick filter are cut with “…”. Screen readers still hear them in full.
  - With `search` alone or with `fields`, after the search field. On a wide window, active filters stand in a row below it.
  - Without `search`, at the start of the bar's end.
  - In a toolbar, in front of the other controls.
- **Order.** Sort a table by its column headings with `tableOrder`. For tiles or a list, put a [`ListOrder`](/en/ui/v2/filter-sort-group/list-order) into `end`.
- **Only what is set.** Put a bar with `statements="only"` into a row of your own that wraps (`display: flex; flex-wrap: wrap`), and show the row while a filter is set. Keep it while `onOpenChange` says that an editor is open, so the last filter can still be changed. The bar does not tell screen readers how many results there are, because the row comes and goes. Do that with [`announce`](/en/ui/v2/dialogs-and-overlays/toast). Pass `results=""` while the number is not known, so nothing in the row moves. In the menu that offers the filters, `choiceWords(field, values, locale)` names the chosen values in the words of the bar, such as “Open, Paid or 3 more”.
- **In a toolbar of your own.** `variant="toolbar"` leaves out the frame and the padding. It has no search. Add `compact` when the toolbar stands in a narrow column on a wide screen.

<Props of="FilterBar" />

### PeriodPicker

Use a `PeriodPicker` when a page has one period and no other filters, such as a report. In a filtered list, declare a `field.dateRange` instead. The [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar) then opens the same calendar. For a single day use a [`DatePicker`](/en/ui/v2/forms-and-input/date-picker).

- Keep the value in your state. It is either `{ kind: "preset", preset }` or `{ kind: "range", from, to }`.
- `onChange` is called when people apply their choice, not on every press.
- Pass `onRemove` only when the page also works without a period.

#### Details

- **Presets.** Codes such as `this-month` or `last-quarter` already know their dates. For a period of your own, add `resolve(today)`, which returns the first and the last day as `YYYY-MM-DD`.
- **Limits.** `max` is the last day people can choose, a date or `"today"`. `maxDays` limits the length and counts both ends. `openEnded` allows a period without a start or an end. `maxDays` and `openEnded` exclude each other.
- **Today.** Pass the same `now` and `timeZone` on the server and in the island. The default time zone is UTC.
- **Dates for your data.** `resolvePeriod(value, field)` from `@k2b/ui/v2/list-query` turns every value into its first and last day. `field` is a `field.dateRange(…)` with the same presets and limits.
- **Keyboard.** The arrow keys move by a day, Page Up and Page Down by a month, with Shift by a year. Enter on a preset applies it. Escape closes the calendar without a change.

<Props of="PeriodPicker" />

### PeriodPanel

Use a `PeriodPanel` when the calendar should open from a button of your own, such as the heading of a report. If the standard button is fine, use [`PeriodPicker`](/en/ui/v2/filter-sort-group/period-picker). Values, presets and limits are the same.

`trigger` receives the button to use. Put your content inside it and nothing around it that can be pressed:

```tsx
<PeriodPanel
  label="Report period"
  presets={presets}
  value={period()}
  onChange={setPeriod}
  trigger={(Trigger) => <Trigger>{label()}</Trigger>}
/>
```

#### Details

- **Previous and next.** `stepPeriod(value, -1, field)` from `@k2b/ui/v2/list-query` returns the period before, and `1` the period after. `field` is a `field.dateRange(…)` with the same presets and limits. Whole months stay whole months. Disable the button when the result is `undefined`, for example after `max` or for a period without an end.
- **Open it yourself.** Pass `open` and `onOpenChange`.
- **More rules.** `possible(value)` disables Apply for a period your page cannot use.

<Props of="PeriodPanel" />

### A filter in a column heading

A date column can have its own filter button in the heading. It opens the same calendar as the [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar). Keep the field in the bar as well, because the phone has no headings and people can hide columns.

`filter` on the column names a `field.dateRange` of the query. Give the bar and the table the same query, state and handler:

```tsx
const filters = tableFilters({ query, state, onChange: change });
const order = tableOrder({ query, state, onChange: change });
const columns: Column<Invoice>[] = [
  { id: "number", title: t.number, cell: (row) => row.number, rest: true },
  { id: "date", title: t.issued, cell: (row) => row.date, filter: "issued", sort: order.by("date") },
];

<Pane
  label={t.invoices}
  controls={<FilterBar query={query} state={state()} onChange={change} history="manual" />}
>
  <Table label={t.invoices} columns={columns} rows={rows()} filters={filters} />
</Pane>
```

#### Details

- **Address.** `change` writes the address and loads the rows here. Restore both on Back and Forward.
- **On the server.** `resolvePeriod(state.filters.issued, query.fields.issued)` returns the first and the last day. It returns `undefined` without a filter and for a preset without dates, such as `never`. Handle that preset yourself. An invalid period throws a `RangeError`.
- **Open ends.** A `field.dateRange` allows a period without a start or an end. Set `openEnded: false` to require both.

### ListOrder

Use `ListOrder` to sort and group a list or tiles. A table is sorted by its column headings instead, so give it only the grouping with `sort={false}`.

- It reads the orders and groups from the same `query` as the [`FilterBar`](/en/ui/v2/filter-sort-group/filter-bar). Pass both the same `state`, `onChange` and `history`.
- Put it into `end` of the `FilterBar`, into `filters` of a [`StatusRow`](/en/ui/v2/lists-and-tables/status-row) or at the end of a [`Bar`](/en/ui/v2/frame/bar).
- It does not sort anything itself. Order and group your rows by `state().sort` and `state().group`.

#### Details

- **Only one of the two.** `sort={false}` leaves out the order. `grouping={false}` leaves out the grouping, for example when a board already shows its groups as columns.
- **Little room.** `sort="icon"` shows the order as a symbol, such as beside a switch between list and tiles.
- **In a filter bar.** In `end` it is not shown below 768 px, because the filter button offers the same choices there. To keep the grouping visible, put `<ListOrder sort={false} />` into `quick` of a bar with `statements="below"`.

<Props of="ListOrder" />

### Lookup

Use a `Lookup` where a surface opens for one choice alone: in a filter, in a `Popover`, or in a dialog that only asks “Which one?”. Its list is open all the time and loads matches while people type. In a `FilterBar`, declare a `field.lookup` and the bar opens it for you.

In a form or beside other fields, use a [`Select`](/en/ui/v2/forms-and-input/select) with `load`. It is one line high, and its matches appear when people type.

- `load(text, { signal, limit })` returns `{ items }`, the best match first. Pass `signal` to your request, so an old search stops.
- `value` always holds the codes, also with `single`. Each choice applies at once.
- Pass the names of the chosen codes as `known`. Otherwise the first picture shows codes.

#### Details

- **Names later.** If you cannot know the names when the page is rendered, pass `resolve`. It receives the codes and returns their items.
- **Not available.** An item with `unavailable: "Already a member"` stays in the list with this reason and cannot be chosen.
- **Many matches.** `limit` is 8 by default and 50 at most. When a search reaches it, a line below the list says so.
- **First values.** An empty field already loads the first values. Set `minChars` to wait for some letters.
- **Keyboard.** ↓ moves from the field into the list, Space or Enter chooses. While a search runs, Enter chooses nothing and searches for the typed text at once, and ↓ moves into the list as soon as the matches are there.
- **In a dialog.** The list never gets lower while it is open, so the dialog around it does not move.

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
