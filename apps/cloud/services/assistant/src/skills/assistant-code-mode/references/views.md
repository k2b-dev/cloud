# Views in the chat

Numbers computed in `code_run` stay in the run. Show them there with
`await cloud.view(blocks)`: the same blocks an app's result uses (Stats, Table,
Detail, Chart, Section, Text, Notice, Cards, Link, Choice). `await
cloud.view.chart(spec)` is the short form of one `Chart` block and also turns
rows into a chart; `await cloud.view.explorer(spec)` keeps its own format. Then
call the **tool** `present({path})` for each returned view the person should
see. Never retype run values into `chart` or `show` arguments or Markdown.
Export the file the run wrote and copy its exact reference with the
chat/Project tools ([File transfers](files.md)). For lasting Code or pages load
`code-authoring`. Return only the key figures mentioned in the answer. If a view
is missing, rerun the script with `cloud.view`. A few values that did not come
from a run use the `chart` or `show` tool. Views hold no HTML; anything to
interact with beyond a Choice uses lasting Code.

## Chart forms

Every chart needs `kind`, `title` and optionally `subtitle` (unit, period or
source). Without `rows`, use these payloads:

| Kind | Payload |
| --- | --- |
| `bar`, `pie`, `donut` | `data: [{label, value}]` |
| `bar`, `marks: "dots"`, `layout: "nested"` | `x: string[]`, aligned `series: [{label, data: (number \| null)[]}]`; each series is a subset of the previous one; positive `total`, even `dots` (default 100) |
| `line`, `scatter` | `series: [{label?, data: [{x, y}], role?}]` |
| `histogram`, `sparkline` | `data: number[]` |
| `boxplot` | `data: [{label, values: number[]}]` |
| `heatmap` | `data: [{x, y, value}]`, text categories, each pair once; at most 17 rows (y), column labels that fit a phone |
| `barGauge` | 1..8 `data` items `{label, value, min?, max?}`; labels at most 10 characters |
| `gauge`, `stat` | `value` |
| every other kind | as in [Chart kinds](chart-kinds.md), which has one example per kind |

For counts inside a capacity, such as clicks inside opens, use nested dots.
The drawing is two dots wide per category; unused capacity stays grey and
missing counts leave a gap. Tooltips and the table keep exact values. Dot
marks round visually and each counts toward the host's mark limit. Use
`format: {style: "percent"}` with fractions and `total: 1` for shares; the
legend shows the latest category or the category at the cursor.

Use the [nested dot example](charts.md) as the spec for `cloud.view.chart`.

Canonical x values are finite numbers or `YYYY-MM-DD[THH:mm[:ss]]`, wall-clock
time without an offset. All series use the same x type. No markup, functions,
`width` or `height` belong in a view.

With `rows` (objects keyed by column name):

- `bar`, `pie`, `donut`, `barGauge`: `x: "labelColumn", y: "valueColumn"`. A label is
  text, a finite number or a `Date`; a `Date` becomes its wall-clock date in
  the run's time zone (`YYYY-MM-DD`, or `YYYY-MM-DDTHH:mm:ss` when it has a
  time). A missing label is an error.
- `line`, `scatter`: `x: "xColumn", y: "valueColumn"` or `y: ["a", "b"]`.
  Each y column becomes a named series. For long format use one y column and
  `series: "groupColumn"`; groups keep first-seen order, and every group cell
  needs a label like a bar's. x may be a number,
  an ISO wall-clock date string, or a `Date`, converted to the run's time zone.
  Converted Date x values that are all at midnight become `YYYY-MM-DD`.
- `boxplot`: `x: "categoryColumn", y: "valueColumn"`; groups observations by
  label in first-seen order.
- `heatmap`: `x: "columnCategory", y: "rowCategory", value: "valueColumn"`;
  aggregate repeated category pairs first.
- `sparkline`: `y: "valueColumn"`.
- `histogram`: `value: "valueColumn"`, optionally `bins` (1..480 or ascending
  edges covering every observation). The default is Sturges' count, capped at
  480, with nice equal-width edges. All observations enter the bins; only their
  counts are stored as a bar of ranges. Bins are half-open; the last includes
  its upper edge. Equal values produce one bin. Use this form for a distribution
  over all rows, rather than sampling 480 observations.

Null or missing y/value cells are skipped; missing labels for retained cells
are errors. Other options keep their normal meaning. The barGauge rows form
creates label/value items; use canonical data for per-item min/max. Gauge and
stat take no rows; give the computed value directly. The histogram rows form
stores a bar of bin counts, so its references are y references to counts.

## Chart options

Axes (`xAxis` on line/scatter, `yAxis` on bar/line/scatter/boxplot) take `label`,
`domain: [min, max]`, `ticks` (2..12), `scale: "linear" | "log"` and `format`.
A log axis needs positive values; an explicit domain must contain the data.
`xAxis.format` and `yAxis.format` take a number format as described under Tables;
a date x axis takes `{date: "day" | "minute" | "second"}` instead.
Pie, donut, gauge, barGauge, stat and heatmap take a root number `format`.
With `showValues` on bars, y ticks use the value format. Pie and donut slices
show shares; their `format` applies to the values in tooltips and the table.

Bar takes `colorByBar`, `showValues`, `legend`; line/scatter take `legend`;
line also takes `area`, `smooth` and series `style: "solid" | "dashed" | "dotted"`.
Line also accepts `forecast: {from, band?: [lower, upper][]}`, `marker: {at, label}`,
`threshold: {value, label}`, `zero`, `step: "before" | "after" | "middle"` and
`legendValues`. The forecast begins at an existing first-series x; bounds match
that series' sorted suffix and lower is at most upper. Forecast, marker,
threshold, `zero: true` or `legendValues: true` enable gaps for null y.
The marker sets the resting legend value;
inspection shows the value at the cursor. See the complete
[cash outlook example](charts.md#forecast-lines), valid for `cloud.view.chart`.

Line/scatter series may have `role: "reference"` for a comparison period:
line defaults to dashed unless style is set, scatter uses hollow points in chat.
Pie/donut take `legend`, `showLabels`; sparkline takes `area`.
Heatmap takes `min`, `max`, `showValues`. Gauge/barGauge take `min`, `max`,
`unit`; gauge also takes `label`. Stat takes `unit`, `delta` in the value's
units, `better: "up" | "down"` and optional `sparkline: number[]`. The host
chooses the change color from `better`; no direction or zero change is neutral.

Bar, line, scatter, histogram and boxplot take up to 8
`references: [{value, axis?, label?}]`. Axis defaults to y; x is allowed only
on line/scatter and canonical histogram. Values match the axis type; Date
references become wall-clock date-time strings. Automatic domains extend to
include references; explicit domains must contain them.
Gauge/barGauge take 1..8 `thresholds: [{value, label?}]`, strictly ascending
within every effective min..max range (defaults 0..100). Colors come from the
palette; supply bounds and labels, not colors.

## Blocks

`await cloud.view(blocks)` takes one block or a list and saves them as one view
file. The server checks them as it checks an app's result in the chat; an error
names what to change. A `Date` anywhere in a block becomes the run's wall-clock
time (`YYYY-MM-DDTHH:mm:ss`), or its calendar day at midnight. Write every
label in the person's language.

| Block | Fields |
| --- | --- |
| `Section` | `title`, `description?`, `icon?` (`ti ti-<name>`), `color?`, `children` |
| `Text` | `text`, `format?: "markdown"` |
| `Notice` | `tone: info \| success \| warning \| danger`, `title`, `text?` |
| `Stats` | `items` (1..6): `{label, value, format?, icon?, tone?, delta?, compare?, note?, trend?}` |
| `Detail` | `title`, `items` (1..100): `{label, value, before?, format?}` |
| `Table` | `title`, `subtitle?`, `columns` (1..20): `{path, label, type?, format?, priority?}`, `rows` (0..200), `empty?`, `search?`, `rowHref?` |
| `Chart` | `description`: a chart description as in Chart forms; `width?: "half"` puts two side by side |
| `Cards` | `title`, `items`, `card: {id, title, subtitle?, facts?, href?}` |
| `Link` | `label`, `href`: an `https:` address or a Cloud resource link |
| `Choice` | `id`, `title`, `description?`, `mode: "one" \| "many"`, `options`, `option: {id, title, subtitle?}`, `submit` |

Paths such as `["amount"]` are property names inside each row, card or option.
A view holds at most one `Choice`; the person's answer comes back to you as
their next message, so the Choice has no `then`. Forms, buttons and images are
not available in chat views.

Related charts go into one `Section` with a title, one `Chart` block each;
give them `width: "half"` for two columns from a 42rem chat column, one on
phones. There is no second y axis: compare measures with different units as
several charts. Grouped and stacked bars are unsupported
([upstream issue](https://github.com/k2b-dev/stdlib/issues/5)).

## Key figures

A `Stats` block holds 1..6 comparable tiles; put it in a `Section` for a title.
Put the overview above charts instead of several cards or stat charts. Each
item has `label` (1..80 characters) and a `value`: a finite number, or short
text (1..80) only for states such as `"OK"`. Tiles are narrow (up to six share
a chat column) and cut long values: prefer `compact` or whole-number formats
for large amounts.

Give each item an `icon` such as `"ti ti-wallet"`. Numbers may have a `format`
(see Tables). `delta: {value, unit?: "points", better?: "up" | "down"}` is a
change as a share (`0.082` reads as +8.2 %) or, with `unit: "points"`, in
percentage points; set `better` only when improvement has a direction.
`compare: {label, value}` names the comparison, `note` is one quiet line under
the figure (scope or period), and `trend` holds up to 60 numbers, oldest first.

### Offers CSV overview

Use a CSV with `price`, `status` and `date` columns and at least two listed
months. Here more offers is the desired direction; the comparison uses the
latest listed month, without claiming that either month is complete.

```js
export default async (_input, { files }) => {
  const [input] = files;
  if (!input) throw new Error("Select an offers CSV.");
  const rows = await cloud.sheet.parseCsv(await input.file());
  const months = new Map();
  let total = 0;
  for (const row of rows) {
    if (typeof row.price !== "number" || !Number.isFinite(row.price) ||
        typeof row.status !== "string" || typeof row.date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) throw new Error("Check price, status and date columns.");
    const month = row.date.slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
    total += row.price;
  }
  const ordered = [...months].sort(([a], [b]) => a.localeCompare(b));
  if (ordered.length < 2) throw new Error("Select at least two months for the comparison.");
  const counts = ordered.map(([, count]) => count);
  const [previous, latest] = counts.slice(-2);
  await cloud.view({
    kind: "Section", title: "Offers overview", description: "Selected CSV · listed months",
    children: [{ kind: "Stats", items: [
      { label: "Offers", icon: "ti ti-file-text", value: rows.length, note: "All rows" },
      { label: "Sum of prices", icon: "ti ti-coin-euro", value: total,
        format: { style: "currency", currency: "EUR", decimals: 2 } },
      { label: "Offers in latest month", icon: "ti ti-calendar", value: latest, note: ordered.at(-1)[0],
        delta: { value: (latest - previous) / previous, better: "up" }, trend: counts.slice(-60) },
    ] }],
  });
  return { offers: rows.length };
};
```

## Tables

A `Table` names each column by a `path` into the row and a `label`. `type` is
`text` (default), `number`, `date` (`YYYY-MM-DD`), `datetime`, `amount`,
`delta`, `bar`, `flow` or `status` (with `states: {value: {label, tone}}`).
Number formats are `{style?: "number" | "percent" | "currency", currency?,
decimals?, compact?}`; currency needs an uppercase three-letter code exactly
when style is currency, percent takes a fraction, and units belong in the
label. Cells are text, numbers, booleans, null, or lists of them. Sort the
rows in the script; the reader can sort again. `search: true` adds a search
field. `priority` (`1` to `3`, default `1`) says how much a narrow screen needs
a column: `3` hides below a table width of 560 px and `2` below 420 px. Give
the first, identifying column and the main figure priority `1`.

A table shows at most 200 rows and 20 columns. For more, aggregate, keep the
top rows and say so, or hand the whole set over as a file with
`cloud.download` and `code_export`.

## Record details

A `Detail` block shows one record with 1..100 fields, such as a checked
invoice: `{label, value, before?, format?}`. A value is text, a number, a
boolean or null; `before` shows the old value struck through. Format dates in
the script or pass a `Date`. Details are read-only rows, not a form.

## Cloud objects in tables

For Cloud objects a script found, give each row the object's title in a column
and a link to it in `rowHref`, instead of Markdown links: a Cloud resource link
is `/open/<type>/~<id>`, such as
`` `/open/${ref.type}/~${encodeURIComponent(ref.id)}` `` for a reference
`{type, id}` from a capability result. The row then opens the thing through
its app with the reader's current access; a saved view grants no access. The
CLI prints the visible cells.

### Overdue unassigned tasks

Discover `spaces.task.focus` and inspect its contract first. Keep filters
unchanged across pages; use `page.hasMore` and `page.nextCursor` from the
capability envelope, not a guessed result path. This query searches readable
Spaces and filters overdue unassigned open tasks on the server.

```js
export default async () => {
  const rows = [];
  let cursor;
  do {
    const result = await cloud.capabilities.run("spaces.task.focus", {
      assignedTo: "unassigned", deadlineFilter: "overdue", limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const item of result.data) rows.push({
      task: item.title, space: item.spaceName,
      href: `/open/${item.ref.type}/~${encodeURIComponent(item.ref.id)}`,
      // An all-day deadline is already a date; a timed one is an instant, and its Date keeps the run's day.
      deadline: item.deadlineAllDay ? item.deadline : item.deadline ? new Date(item.deadline) : null,
    });
    cursor = result.page?.hasMore ? result.page.nextCursor : undefined;
  } while (cursor);
  rows.sort((a, b) => String(a.deadline).localeCompare(String(b.deadline)));
  await cloud.view({
    kind: "Table", title: "Overdue unassigned tasks", subtitle: "Readable Spaces · current snapshot",
    columns: [{ path: ["task"], label: "Task" }, { path: ["space"], label: "Space" },
      { path: ["deadline"], label: "Deadline", type: "date" }],
    rows: rows.slice(0, 200), rowHref: ["href"],
    empty: "No overdue unassigned tasks",
  });
  return { tasks: rows.length, shown: Math.min(rows.length, 200) };
};
```

## Explorer

Use `await cloud.view.explorer({title, subtitle?, rows, columns?, views, controls?})`
for one computed dataset the reader should filter, step through or compare.
For categorical CSV or spreadsheet analyses where the reader will compare or
filter (status per category, price against stock), return a `Stats` block with
key figures and an explorer over the rows. A single answer stays key figures or
a chart.
Do not default to isolated distributions or an offer to build a filter app.

A column is a name or `{id, label?, type?, format?}`; without columns, keys
appear in first-seen order. An omitted type becomes `number` when all non-null
cells are numbers, `datetime` when all are Dates, `ref` when all are Cloud
references `{type, id, title?}`, otherwise `text`. Explicit types are `text`,
`number`, `date`, `datetime` and `ref`; a `ref` cell shows its title and opens
the thing. Number formats are those of Tables plus `unit`. The stored file has `view: "explorer"`, typed columns and data rows. Each of
1..6 views has a unique `id` (1..40 characters), a switcher `label` (1..80),
and one of these mappings:

| Kind | Mapping |
| --- | --- |
| `bar` | `x: "labelColumn", y: "numberColumn"` |
| `line`, `scatter` | `x: "numberOrDateColumn", y: "numberColumn"` or `y: ["a", "b"]`; optional `series: "groupColumn"` with a single y |
| `heatmap` | `x: "columnCategory", y: "rowCategory", value: "numberColumn"` |

Every mapping names an existing column. Line/scatter x needs a number, date
or datetime column; y is one number column or 1..8 unique number columns.
Ref columns are allowed, but appear only in the table. They cannot be used for
x, y, series, heatmap value, filter or step. Bar x and heatmap x/y accept any
other column type. Labels use the table's localized cell text. Keep years and codes as text so they are not shown as 2,025.

`controls: {filter?: "column", step?: "column", compare?: boolean}` applies to
the whole dataset. Filter and series columns need a non-null cell in every row
and at most 8 distinct values. Step needs non-null cells and at most 480 distinct
values, in first-seen order; the last step opens initially. Comparison requires
a step and only line/scatter views. Use the comparison pin to keep the current step, then move the slider. The
pinned step adds dashed lines or hollow scatter points in the same colors. Hidden series keep their palette slots.

Bars need one row per displayed x label per step; heatmaps need one row per
displayed x/y pair per step. Without a step, this applies to the whole dataset.
Aggregate in the script to the grain you want to compare. Null y/value cells
produce no marks; line/scatter also skip null x cells. Numeric axes and heatmap
color bounds cover the whole dataset, so filtering and stepping never rescale
them. Date x axes follow the shown points. Validation rejects unsafe axis
precision and heatmap labels that cannot fit a phone, across all steps.

Limits are 3,840 rows, 100 unique columns, 6 views and 3,840 marks per view
(rows × y columns), within the 1 MiB file limit. Each view draws at most 480
bars per step (in total without a step) and 480 points per series per step;
aggregate, keep the top rows or add a step beyond that. Titles use 1..160
characters, subtitles 1..300, column ids and labels 1..80. Number formats belong only to
number columns. No extra keys, markup options or functions belong in the spec.

Filtering, steps, comparison, row selection and sorting happen locally and reset
on reload. The table shows the rows of the current state, including the pinned
step when comparing; **Copy data** copies those rows. The CLI prints the initial
state's table. Interaction an explorer cannot express uses lasting Code and code-authoring.

## Choose and label

Sort bars of counts or totals by value unless the categories have their own
order; a pie or donut fits only two to four shares of one whole. Use a histogram
for continuous values, and give color a meaning (series, threshold, a category
the legend names): do not use `colorByBar` to decorate bars the axis already names. Name the measure as computed in the title or subtitle,
such as "Sum of price × stock" or "Number of orders". The answer text gives findings and
caveats, not the values the view shows.

## CSV result

Select the CSV path with `code_run.inputPaths` and read it in the script;
`read_file` shows at most its first block to learn the columns. This script
returns key figures in a `Stats` block, an explorer of price against stock
and stock value per product with one status filter, and a histogram of every
price:

```js
export default async (_input, { files }) => {
  const [input] = files;
  if (!input) throw new Error("Select a CSV with product, category, status, price and stock columns.");
  const source = await cloud.sheet.parseCsv(await input.file());
  const rows = source.map((row) => {
    if (typeof row.product !== "string" || typeof row.category !== "string" ||
        typeof row.status !== "string") throw new Error("Check product, category and status columns.");
    if (typeof row.price !== "number" || !Number.isFinite(row.price) ||
        typeof row.stock !== "number" || !Number.isFinite(row.stock))
      throw new Error("Every price and stock must be a finite number.");
    return { product: row.product, category: row.category, status: row.status,
      price: row.price, stock: row.stock, stockValue: row.price * row.stock };
  }).sort((a, b) => b.stockValue - a.stockValue); // the bar view reads as a ranking
  if (new Set(rows.map((row) => row.product)).size !== rows.length)
    throw new Error("Use one row per product; aggregate repeated products first.");
  const stock = rows.reduce((sum, row) => sum + row.stock, 0);
  const stockValue = rows.reduce((sum, row) => sum + row.stockValue, 0);
  await cloud.view({
    kind: "Section", title: "Inventory overview", description: "Selected CSV · stock value = price × stock",
    children: [{ kind: "Stats", items: [
      { label: "Products", icon: "ti ti-package", value: rows.length },
      { label: "Stock", icon: "ti ti-stack-2", value: stock, note: "Units" },
      { label: "Stock value", icon: "ti ti-coin-euro", value: stockValue,
        format: { style: "currency", currency: "EUR", decimals: 2 } },
    ] }],
  });
  await cloud.view.explorer({
    title: "Inventory", subtitle: "Selected CSV · stock value = price × stock",
    rows,
    columns: ["product", "category", "status",
      { id: "price", label: "Price", format: { style: "currency", currency: "EUR" } },
      { id: "stock", label: "Stock" },
      { id: "stockValue", label: "Stock value", format: { style: "currency", currency: "EUR" } }],
    views: [
      { id: "price-stock", label: "Price and stock", kind: "scatter", x: "price", y: "stock", series: "status" },
      // Keep the per-product bars within the chart limit.
      ...(rows.length <= 480 ? [{ id: "stock-value", label: "Stock value", kind: "bar", x: "product", y: "stockValue" }] : []),
    ],
    controls: { filter: "status" },
  });
  await cloud.view.chart({
    kind: "histogram", title: "Price distribution", subtitle: "EUR · all rows",
    rows, value: "price",
  });
  return { products: rows.length, stock, stockValue };
};
```

With more than 480 products the example leaves out the bar view; show a top-N
ranking as a `cloud.view.chart` instead. The scatter still allows at most 480
products per status; aggregate or add a step column beyond that.

Present all three returned view paths. State the key findings and any missing-data
limits in the answer. A distribution over all rows (histogram, boxplot) stays a
`cloud.view.chart` next to the explorer; explorer views draw one mark per row.

## References, limits and errors

`cloud.view(blocks)` and `cloud.view.chart` return `{path, title?, summary}`:
the view file's path, the first block's title, and one line that says what the
person will see, **no values**. An explorer returns `{path, view: "explorer",
title, subtitle?, rows, columns, views, step, filter, compare}`, where `views`
lists `{id, label, kind}` without data and control flags are booleans. The run
snapshot's `views` contains these references. Present each path directly;
there is no export step. The CLI prints the blocks as text, or the explorer's
initial-state table.

Limits for a chart: 8 series, 480 values per series or data list, 3,840 marks;
aggregate before. A block view holds at most 256 blocks, 12 levels deep, and
256 KiB as JSON; an explorer file at most 1 MiB. Views and captured downloads
share 64 outputs per run. Server rejection uses `error.code === "invalid"`;
the message names the path or what to change. Fix the script using that
message.

Files live under `/views/<title-slug>-<hash8>.view.json`, appear in the chat's
file list and can be downloaded. Model write tools cannot write below `/views`.
Every reader validates again; an invalid file stays an ordinary file.
Use `cloud.chart()` for chart markup inside PDFs.
