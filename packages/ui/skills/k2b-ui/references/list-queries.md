# List queries: filter, sort, group

The one way to let people filter, sort or group a list or table. Recipe:
`recipes/filtered-table.tsx`.

## The three parts

1. **Declare** the list once with `defineListQuery` from
   `@k2b/ui/v2/list-query`, in a module the server and the island both
   import. Every field, value, sort and group is declared; labels are the
   app's final strings, keys and values are stable codes in the address.
2. **Read** the address on the server with `query.parse(searchParams)`, query
   your own data with your own access checks, and render the first picture
   from that state. Resolve the names of lookup codes there too.
3. **Show** it with `FilterBar` (in `Pane status`, above the `StatusRow`) and
   `ListOrder` (in `StatusRow filters`). Only where the list has no
   `StatusRow`, `ListOrder` stands in `FilterBar end`, and the bar is the
   one status row (recipe `files.tsx`). Both write the address first and
   then call `onChange` with the new state; the app loads its rows for it.
   The address keeps the new state when that load fails.

```tsx
<Pane
  label="Artikel"
  status={
    <>
      <FilterBar query={articleQuery} state={state()} onChange={change} results={`${total} Artikel`} />
      <StatusRow lead={`${total} Artikel`} filters={<ListOrder query={articleQuery} state={state()} onChange={change} />} />
    </>
  }
>
```

## Search with worded filters

When search is the main way into a list, use `FilterBar search` with an `Input`
and `fields` for the field keys that should always have a button. A choice reads
`Kind: Invoice`; an unset field keeps its name. Do not build a toolbar of your own.
Desktop search is up to 420 px wide and 36 px high. A draft can sit beside it.
Applied filters wrap below it as whole statements. Clearing them keeps the text.
Below 1024 px search fills its own 44 px row. The funnel below opens the existing
sheet. If another row already shows the count, pass it in `sheetResults`
instead of `results` to name the phone action without repeating the count.
Keep `quick` available. Give `results` the real count, including zero, and
use `resultsState` for loading and failure. For searches submitted with Enter,
set `send.clearOnEscape` on the input to submit an empty query with Escape.
The form keeps the filters and leaves the field focused.
`search` uses the full bar and cannot be combined with `variant="toolbar"`.
Keep a toolbar's search in its host.

```tsx
<FilterBar
  query={orderQuery}
  state={state()}
  onChange={change}
  fields={["kind", "status", "owner", "year", "place"]}
  search={<Input type="search" icon="search" label="Search orders" value={state().search ?? ""} onInput={changeSearch} />}
/>
```

`changeSearch` derives the state with `orderQuery.set(state(), "q", text)`;
when valid, write `orderQuery.serialize(next)` to the address and load the list,
using the same path as the page's other navigation.

## Field kinds

| Kind | Statement | Editor |
| --- | --- | --- |
| `choice` | "Status ist Eingegangen oder Geprüft" | listbox with checks (one tick with `multiple: false`), counts with `counts: true` |
| `lookup` | "Lieferant ist Beispiel GmbH" | `Lookup`: search, 200 ms wait, abort, placeholders, empty, failed with retry |
| `numberRange` | "Preis ab 500 €", "500 € bis 2.000 €" | presets and two fields, applied on Enter or leaving the field |
| `dateRange`, `timeRange` | "Eingang letzte 30 Tage" | presets, then "Von …" and "Bis …" with their values; each opens a `DatePicker` beside the editor like a submenu (to the left where the right has no room; a sheet step on the phone). `timeRange` adds hour and minute, applied with "Übernehmen" |
| `bool` | "2FA ist aus" | yes or no |
| `text` | "Request-ID ist 7f3a9c" | one field |

A field with `required` (a log's time range) is framed like a field and has
no × at its default; changed, it is tinted and × returns it to the default.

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
