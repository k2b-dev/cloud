# Chart

`Chart` renders typed chart data as responsive SVG. The caller owns the data, query, time range, labels, units, and surrounding explanation.

## Use Chart

Use it to show a trend, distribution, comparison, geographic series, or state history.
To pick a kind by what you want to show, start in the [chart showcase](/en/ui/charts): every kind has a live
example with its states, its description as TSX and JSON, and its options.

Every non-empty chart has tooltips, keyboard inspection, and tap by default; see [How to customize](#how-to-customize).

Use `StatCell` for one value. Use `DataTable` when readers need exact records rather than a visual summary.

## Save a chart as JSON

`ChartDescription`, `ChartInput`, `ChartNumberFormat`, and `ChartFormat` are
owned by `@k2b/ui/charts`. A portable node uses `{kind, title, ...}` and named
formats such as `{style: "currency", currency: "EUR"}`. It contains no
callbacks. Use ISO text for dates and `null` for missing observations.

The portable Zod validator `chartKinds()` from `@k2b/editor/charts` is checked
against those types at compile time. It normalizes null gaps to non-finite
renderer values; stacked area keeps its nullable series. Keep the original JSON when saving. Its optional limits are
host policy. Each consuming application keeps its own input budget.

## Import

```tsx
import {
  Chart,
  type ChartLabels,
  type ChartKind,
  type ChartProps,
  type ChartSelection,
  type ChartTooltip,
  type ChartTooltipFormatter,
  RangePicker,
  type RangeOption,
  type RangePickerProps,
  type StateTimelineChartOptions,
  type StateTimelineDomain,
  type StateTimelineInterval,
  type StateTimelineRow,
  type StateTimelineState,
} from "@k2b/ui";
```

## Chart kinds

`kind` selects the data and options accepted by the underlying chart:

- `line` and `scatter` for series, `sparkline` for a compact trend;
- `bar`, `pie`, and `donut` for category values;
- `histogram` and `boxplot` for distributions;
- `gauge`, `barGauge`, and `stat` for bounded values;
- `heatmap` and `map` for spatial values;
- `stateTimeline` for intervals with discrete states.

TypeScript narrows the remaining properties from `kind`. `width` and `height` are removed from the accepted chart options: CSS fits the server-rendered SVG to the component’s box.

## Typed components and portable core

Import `Chart` from `@k2b/ui`. The drawing-only `@k2b/ui/charts` entry also works without a DOM. `Chart.Line`, `Chart.Bar`,
`Chart.Pie`, `Chart.Donut`, `Chart.Scatter`, `Chart.Sparkline`, `Chart.Histogram`,
`Chart.Boxplot`, `Chart.Gauge`, `Chart.BarGauge`, `Chart.Stat`, `Chart.Heatmap`,
`Chart.Map`, and `Chart.StateTimeline` accept only their kind's options.
They render exactly the same markup as `<Chart kind="…" … />`.
Keep the discriminator form for saved JSON and dynamic chart selection.

```tsx
import { Chart } from "@k2b/ui";

<Chart.Pie data={[{ label: "Imports", value: 42 }, { label: "Exports", value: 28 }]} />
<Chart kind="pie" data={[{ label: "Imports", value: 42 }, { label: "Exports", value: 28 }]} />
```

`@k2b/ui/charts/core` works on the server and in browser code without Solid or
DOM dependencies. Use `layout(spec, { width, height })` and `toSvg(scene)` for
a fixed logical scene, or `renderChartSvg(spec, width, height)` for the same SVG
that `Chart` displays. `chartRenderHeight(spec)` calculates the standard height.
For a bar gauge in a host without an explicit height, opt into its compact row
height with `chartRenderHeight(spec, { contentHeight: true })` and pass the result
to both the drawing and its container. The standard calculation keeps its
280-unit minimum; explicit-height drawings keep their existing geometry.

```ts
const spec = { kind: "barGauge" as const, data: [
  { label: "CPU", value: 65 }, { label: "Memory", value: 72 },
] };
const height = chartRenderHeight(spec, { contentHeight: true });
const svg = renderChartSvg(spec, 480, height);
```

`prepareChartSnapshot` prepares that drawing and its keyed inspection data for
`ChartSnapshotView` and `ChartExplorer`. Its optional third argument forwards
`{ contentHeight: true }` to the height calculation for unsized bar-gauge hosts.
Existing root imports remain supported.

```ts
import { layout, toSvg } from "@k2b/ui/charts/core";

const scene = layout({ kind: "bar", data: [{ label: "Imports", value: 42 }] },
  { width: 480, height: 280 });
const svg = toSvg(scene);
```

The core owns `ChartKind`, `ChartDatum`, `ChartDatumRole`, `ChartDrawingOptions`,
`ChartRenderOptions`, `ChartSelection`, and the tooltip types. `isChartDatum`,
`sameChartDatum`, and `chartDatumRoles` expose the inert inspection protocol.
The renderer registry and namespace map stay internal.

`@k2b/stdlib` has no charts. Code that used its chart module imports the same
names from the core: `charts`, the 14 named SVG functions, and their
numeric/layout helpers such as `computeDomain`, `niceStep`, `autoBin`, and
`computeBoxStats`. Those raw functions keep the stdlib signatures and markup;
use `renderChartSvg` or scenes for the UI bar and timeline layouts.
`renderBarChartSvg` and `barChartLayout` remain available
from `@k2b/ui/charts` too. Raw SVG in a browser needs `inspectChart` from
`@k2b/ui/chart-inspection`; prefer `Chart` inside an island for an interactive UI.

For standalone SVG and PDF output, `chartSvgWithUiPalette(svg)` replaces the
embedded palette defaults and numeric color-variable fallbacks with the eight
colors in `base.css`: blue, green, amber, violet, pink, cyan, lime, and orange.
Use it around `toSvg(scene)` or any raw renderer's result when the export should
match the UI palette without loading chart CSS. Geometry, labels, inspection
data, semantic tones, and explicit threshold colors stay intact. Existing
renderer calls retain their historical bytes, including the old embedded
palette, until you opt into the conversion.

Notebooks applies this conversion to its PDF figures and separate browser
print copy. Notes share images also use the UI palette before rasterization.
Interactive charts and snapshots in hosts that load the chart stylesheet keep
their existing SVG bytes.

```ts
import { chartSvgWithUiPalette, toSvg } from "@k2b/ui/charts/core";

const printSvg = chartSvgWithUiPalette(toSvg(scene));
```

`ChartNumberFormat`, `ChartDateFormat`, and `ChartFormat` describe portable
presentation. Number formats use `style: "number" | "percent" | "currency"`,
with optional `currency`, `unit`, `decimals`, and `compact`. Date formats use
`{ date: "day" | "minute" | "second" }`. The editor validates these descriptions
before turning them into formatter callbacks; callbacks are not saved JSON.

To add a chart kind, register its pure renderer in `charts/core/registry.ts`. Its key defines the
discriminator and capitalized namespace member, including the narrowed props.
Keep any kind-specific presentation adaptation in `renderChartSvg`. Add a
fixture to `packages/ui/test/charts/fixtures.ts`; the namespace render test checks both forms.


## Line charts in a narrow pane

Give the chart the available height. On v2 screens the axes keep a gap in
screen pixels when the drawing stretches. After the font loads, the chart
measures the tick labels, makes room for the widest amount and hides dates
that would overlap. A vertical reference near the right edge faces inward.

## Reference lines

Give each reference its own `style` (`solid`, `dashed`, or `dotted`) and optional
semantic `tone` (`neutral`, `info`, `success`, `warning`, or `danger`). Leaving
both out keeps the existing dashed line. The tone also colors its label; use a
label and line style so color is not the only distinction. This works for both
axes of line and scatter charts, and for references on bars, histograms and box plots.

```tsx
<Chart.Line
  series={[{ data: [{ x: 1, y: 12 }, { x: 2, y: 21 }] }]}
  references={[
    { value: 14, label: "Target", style: "solid", tone: "success" },
    { value: 18, label: "Forecast", style: "dashed", tone: "info" },
    { value: 20, label: "Limit", style: "dotted", tone: "danger" },
  ]}
/>
```

## A legend above a line chart

For `kind="line"`, combine `legend` with `legendPlacement="top-start"`
to show complete series names in a wrapping legend above the plot. The
legend and plot share the height you give the outer `class` or `style`;
the legend does not add height outside that box. In a fixed-height box, the
legend takes at most 44px or 40% of the height, whichever is smaller, leaving
at least 60% for the plot. A single line uses 30px including its spacing.
Longer legends scroll; focus the legend to scroll with the keyboard. Complete
names remain available without truncation. Omitting the option preserves the SVG
legend below the plot; `legend={false}` suppresses either legend.

Names, fallback names (`Series N`), indices and palette overrides match the
renderer, including empty series alongside populated series. The initial
server and browser layout uses the same markup. Pointer inspection,
keyboard inspection and linked cursors follow the actual plot below the legend.

```tsx
<Chart kind="line" legend legendPlacement="top-start"
  style={{ height: "18rem" }}
  series={[{ label: "Orders", data: [{ x: 1, y: 12 }, { x: 2, y: 18 }] }]} />
```

## A line with a track of bars

A day of weather reads as one chart: the temperature as a line whose colour
follows its value, the chance of rain as bars in a track under it, and the night
hours as quiet bands behind both. All of it shares the X axis. A chart never puts
a second Y axis over the lines; a second measure gets a track of its own.

- `bands` shades ranges of X, clipped to the plot, behind the grid and the data.
  A band's `label` names it to assistive technology.
- A series with `colorScale` takes the colour of its value: give stops in rising
  order, each a value and a tone. Between two stops the colour blends; below the
  first and above the last it stays theirs. The legend swatch shows the scale.
- `track` draws bars in a strip of their own under the plot: its `label` stands
  above it and names its scale, which shows its lowest and highest value at the
  strip's start, written with the track's `format`. The scale starts at 0 unless
  `domain` says otherwise, and a track of zeros (a dry day) keeps 0 to 1;
  `height` sets the strip (default 48 px). Each bar stands under its X and
  carries its value as a title. The X axis's labels stand under the track. The
  line's plot stays at least as tall as the track: a chart too low for both,
  such as a small widget, draws the line alone and marks the drawing with
  `data-track="omitted"`, so show the track's values elsewhere too, such as in
  a table.

```tsx
<Chart kind="line" timeAxis={{ timeZone: "Europe/Berlin" }}
  series={[
    { label: "Temperatur", data: temperature, colorScale: [
      { value: 0, tone: "blue" }, { value: 10, tone: "amber" }, { value: 20, tone: "red" },
    ] },
  ]}
  bands={[{ from: dusk, to: dawn, label: "Nacht" }]}
  track={{ label: "Regen", data: rain, format: (value) => `${value} %` }}
  yAxis={{ format: (value) => `${value}°` }} />
```

## A state timeline

A state with its own `color` fills its intervals and its swatch with that
colour. The series palette applies only to states without a colour. Give each
state a `label` as well: the colour and the word name the state together.

The legend stands below the timeline and wraps at any width. It takes at most
40% of the height that you give the chart. Each lane keeps at least 18 px; a
legend that needs more room keeps one line and scrolls, and takes the focus for
that. A height of your own needs room for both: at least three quarters of the
drawing (about 50 px and 18 px a lane) and 28 px for the legend. In a lower box the
lanes get less. Each lane
name starts at the left edge. The label column cuts off a long name with a
short fade before the plot. The full name stays in the tooltip and in the
lane's accessible name.

Pass `now` to mark the present moment: a thin line in the accent over the
lanes, with "Jetzt" on the time axis at that time (axis labels close to it
give way; the band above the lanes belongs to the zoom controls). The chart reads no clock of its own, so give it
the time the server answered with; the server and the first picture in the
browser then draw the same line. Without `now` there is no line. Give `now` in
the unit and base of your `domain` and `from`/`to` (Unix milliseconds for
instants); a day that a clock change shortens or lengthens is yours to lay
out in `domain`.

An interval of a few seconds on a day is still drawn 3 units wide, centred on
its start, and keeps its link and tooltip. Mark a start still to come with
`planned: true`: it is an outline in its state's colour over a faint fill,
not a filled region, its accessible name ends with "geplant" (unless the
state's own label says so), and the legend adds "Geplant". Give a planned
state a dark or neutral colour, such as slate: its thin outline must stand
out from the surface.

```tsx
<Chart kind="stateTimeline" legend interactive style={{ height: "100%" }} now={requestTime}
  states={[{ state: "error", label: "Failed", color: "#ef4444" }, { state: "scheduled", label: "Scheduled" }]}
  rows={[{ label: "worker:files:thumbnails", intervals: [
    { from: 0, to: 60_000, state: "error" },
    { from: 7_200_000, to: 7_201_000, state: "scheduled", planned: true },
  ] }]} />
```

## Bar charts

A bar chart labels every category; it never thins or drops category labels.
The layout follows from the data alone, so the server and the browser draw the
same thing:

- **Columns** when every label fits below its column in a 320px phone column.
  Values stand on the columns when they fit their slot. Category labels keep
  their pixel distance from the axis: in a box shorter than the drawing they
  hang below it, so leave room for one line of text below a short chart.
- **Rows** otherwise: one row per category, the label left of its bar and the
  value at the bar's end, negative bars to the left of the zero line. Labels
  wrap to two lines; longer ones end with an ellipsis and keep the full text
  as a title, in the tooltip, and in the table. Rows keep their pixel height:
  the drawing grows with the categories, and a box with a fixed height scrolls
  them. Give a bar chart a box that can grow when it may hold many categories.

Set `xAxis={{ ordered: true }}` when the categories follow each other, such as
days or steps. They stay columns in any number, and only every n-th label shows
when they do not all fit, as on a time axis, starting with the first label that
fits inside the drawing. The tooltip and the table keep every label.

`xAxis.label` and `yAxis.label` title the categories and the value: above the
rows, or above the value axis and below the categories of columns. Format the
value with its unit in `yAxis.format` (or `valueFormat` when printed values
need more precision than ticks), for example
`new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format`.
Set `showValues={false}` to keep a value axis instead of printed values.
A host that draws at its measured width passes it as `displayWidth`.
`renderBarChartSvg` and `barChartLayout` from `@k2b/ui/charts` draw the same
SVG without the component.

A single bar chart has one series and no legend: the title names it, and the
value title names the measure. Charts with several series, such as lines, show
a legend.

Axis, category and value text uses the UI font with tabular figures.

```tsx
<Chart kind="bar"
  data={[{ label: "Apples", value: 418000 }, { label: "Pears", value: 212500 }]}
  xAxis={{ label: "Fruit" }}
  yAxis={{ label: "Revenue", format: (v) => euro.format(v) }} />
```

## Several bar series and period comparison

Keep category labels in `x` and pass one equally long `data` array per series.
`null` means a gap. Grouped bars each start at zero. Stacked bars accumulate
nonnegative segments; negative stacks are rejected at the portable JSON entry.
With `normalize`, positive totals fill 100%; a zero total stays a gap.

```tsx
<Chart kind="bar" layout="stacked" x={["Q1", "Q2"]}
  series={[{ label: "Store", data: [35, 42] }, { label: "Web", data: [24, 31] }]} />
```

Add `compare={{ label: "Previous", data: [28, 39] }}` to a single current
series. The previous bars appear hatched on the left; current bars appear solid
on the right. Both totals remain in the legend until inspection shows the
category values. The tooltip includes the percentage change; a zero previous
value has no defined percentage and displays `–`.

Use `kind="hbar"` for horizontal stacks with `series: string[]` and
`rows: { group?: string; label: string; values: (number | null)[] }[]`.
Each row ends with its total; segment values print only where they fit.
Group headings follow first appearance. All source values remain in the
accessible table, including values that do not fit on a segment.

Horizontal row drawings stay within `--k2b-row-measure` (40rem by default), keeping labels and values together in wide frames. Narrow frames use their available width. This applies to automatic and explicit bar rows, including horizontal segments.

`Chart.Bar` exposes grouped, stacked and compared columns; `Chart.Hbar` exposes horizontal segments. The matching JSON kinds are `bar` and `hbar`, and both use the portable `@k2b/ui/charts/core` renderer. A host that loads horizontal drawing on demand can reserve `hbarLayout(spec, size).height` and pass the same prepared geometry to `renderHbarLayoutSvg(spec, geometry)` when its drawing module arrives.

Both renderers inspect whole categories. A calm band appears behind the active
category on pointer hover without outlining its segments. Keyboard inspection
and controlled selection outline the marks using their series color. Arrow keys move between categories,
Home/End jump to the edges, Enter pins and Escape closes inspection. A tap
selects only when it has not become a swipe.

Category hover bands carry a transparent SVG presentation fill, so standalone SVGs and base-styled print or app frames retain the same drawing. Series legends keep each value six pixels after its label, use at most one quarter of the frame, and truncate long names; the tooltip and data table retain full names. Dense grouped bars drop their inner gap before reducing bar width. Category labels stay whole and thin to fit. Missing totals display “–”; zero observations remain zero. Comparison changes and total labels inherit the UI locale.

## Props reference

Use the discriminated `ChartProps` union to type data builders without widening
`kind` to `string`:

```tsx
const options = {
  kind: "scatter",
  series: [{ label: "Cached", data: [{ x: 50, y: 30 }] }],
  style: { height: "14rem" },
} satisfies ChartProps;

<Chart {...options} />;

type ScatterProps = Extract<ChartProps, { kind: "scatter" }>;
```

All kinds accept these wrapper props:

| Prop | Type and behavior |
| --- | --- |
| `kind` | Required literal from the 14 kinds above. Determines the data payload and allowed options. |
| `class` | Optional class on the wrapper. |
| `style` | Solid `JSX.CSSProperties` or a CSS string on the wrapper. Set height here, not with a `height` prop. |
| `labels` | Optional `ChartLabels` overrides. Keys: `empty`, `series`, `interactiveMap`, `interactiveTimeline`, `interactiveLine`, `interactiveChart`, `zoomIn`, `zoomOut`, `resetMap`, `resetTimeline`. Region names fall back to a nonblank chart `title` (or `label` for stat/gauge), then the inherited UI messages. Other omitted keys use the inherited UI messages. These do not rename tooltip fields; use `tooltip` for domain labels. |
| `interactive` | Boolean, default `false`. Enables map and state-timeline navigation: pan, zoom and reset controls. Tooltips and keyboard inspection work without it, including with `interactive={false}`. |
| `timeAxis` | Line charts only: `{ timeZone, locale? }` when X values are instants in Unix milliseconds. Ticks land on round wall times in `timeZone`: minutes (1, 2, 5, 10, 15, 30), hours (1, 2, 3, 6, 12), days (1, 2, 3), Monday weeks (1, 2), months, or years, the finest step that keeps about `xAxis.ticks` + 2 ticks; without `xAxis.ticks`, as many as fit along the drawing at about 56 px a date, at least five. Ticks follow the zone across daylight-saving changes. `xAxis.format` labels them; without it a tick shows its clock time, the day at local midnight, the month, or the year in `locale`. Without `xAxis.domain`, the axis spans the plotted instants. Snapshots for `ChartExplorer` take the same option. A drawing stretched to a box narrower than it was drawn hides every second date first, then every fourth, so dates never overlap; the first stays. |
| `maxGap` | Line charts only: positive finite distance in numeric X units (milliseconds for epoch timestamps). Larger distances start a new line segment; isolated samples remain visible. Supports straight, smooth and step lines. Combining it with `area` or `errorBand` fills throws. Omit it to preserve continuous lines. |
| `cursor` | Optional `ChartCursor` from `createChartCursor()`. Connects line charts by numeric X value; other kinds ignore it. Hover is independent of `selected` and does not reload data or rebuild SVG. |
| `selected` | Optional `ChartDatumRef \| null`: `{ role, index, seriesIndex? }` using the current input snapshot. Highlights a datum without selecting it or opening a tooltip. Missing references paint nothing. Map stable application IDs to these indices after every data replacement. |
| `tooltip` | Synchronous `(selection: ChartSelection) => ChartTooltip`. Customizes the always-on tooltip. Omit for the built-in tooltip. Does not accept JSX, HTML, or a promise. |
| `onSelect` | Optional synchronous `(selection: ChartSelection) => void`. Click, tap, and Enter emit selection; hover and focus do not. Use `selected` for a controlled highlight. |

Do not pass `width`, `height`, or `inspect`: the wrapper owns them.
Do not invent `dataKey`, `xKey`, `yKey`, `onClick`, or `renderTooltip` props.
Convert application records into the payload for the selected kind.

Except for `sparkline` and `stateTimeline`, core renderer options also include
`className?: string` (on the SVG, distinct from wrapper `class`),
`title?: string`, `subtitle?: string`, and
`padding?: number | { top?: number; right?: number; bottom?: number; left?: number }`.
Padding is in logical SVG units; Cartesian defaults are top 16, right 16,
bottom 32, left 40. Support for header/padding layout varies with the renderer;
use surrounding HTML for a consistent card title.
`sparkline` supports `className` but has no title, axes, or padding prop.
The UI-owned `stateTimeline` contract supports only its options below plus the
wrapper props; it does not inherit the raw core timeline options.

### Data and options by kind

All payloads below are arrays, not accessors. Pass `series={series()}` for a
Solid signal. Boolean options default to `false` unless stated otherwise.

| Kind | Required payload | Additional options and defaults |
| --- | --- | --- |
| `line` | `series: Series[]` | `xAxis`, `yAxis`, `references`, `legend`; `smooth=true`, `area=false`, `points=false` (a hollow ring in the series colour on every value, above the line), `step?: "before" / "after" / "middle"` (overrides smoothing), `autoVariant=false`, `errorBand=false`, `legendValues=false`; `forecast?: {from, band?: [number, number][]}`, `zero=false`, `threshold?: {value, label}`, `marker?: {at, label}`; `bands?: {from, to, label?}[]` (quiet X ranges behind the data, such as night hours). A series accepts `colorScale?: {value, tone}[]` (rising stops; the line's colour follows its value; tones `blue`, `cyan`, `green`, `amber`, `orange`, `red`, `violet`, each at least 3:1 against light and dark surfaces). `track?: {label, data, format?, domain?, height?}` draws bars in a strip of their own under the plot, on the same X axis, never as a second Y axis. In forced colors a scaled line takes the text colour and bars and bands the muted one. See [A line with a track of bars](#a-line-with-a-track-of-bars). |
| `scatter` | `series: Series[]` | `xAxis`, `yAxis`, `references`, `legend`, `autoVariant=false`, `trendline=false`; `sizeRange?: [number, number]`, default `[3, 12]`, applies only if a point has finite `size`. No `pointRadius` prop. UI markers have a fixed visual enlargement independent of plot width. |
| `bar` | `data: { label: string; value: number }[]` | `xAxis?: { label?: string; ordered?: boolean }` titles the categories, and `ordered` keeps days or steps in columns with sparse labels; `yAxis` (its `label` names the value, its `format` writes ticks and values), `valueFormat?: (number) => string` for printed values and tooltips, `references`, `colorByBar=false`, `showValues` (default: when readable), `legend=false` (used only with `colorByBar` in columns), `displayWidth?: number`. Negative values are supported; baseline includes zero. Items accept `colorIndex?: number` when `colorByBar` is enabled. Aligned `x` and `series` support `layout="grouped"` or `"stacked"`; `normalize` shows 100% shares. See [Bar charts](#bar-charts). |
| `pie`, `donut` | `data: { label: string; value: number }[]` | `showLabels=false`, `legend=false`, `innerRadius?: number` (outer-radius fraction, clamped to 0–0.95; defaults: pie 0, donut 0.6). Items accept `colorIndex?: number`. Only positive finite values produce slices. Prefer a legend for many small slices. |
| `sparkline` | `data: number[]` or `Point[]` | `smooth=true`, `area=false`, `showLast=false`, `showMinMax=false`. Numeric arrays use the original array index as X; points sort by X. |
| `histogram` | `data: number[]` of observations | `bins?: number` (equal-width bin count) or `number[]` (ordered bin edges); omitted uses `ceil(log2(n)) + 1`. `xAxis`, `yAxis`, `references`. Supply at least two distinct finite edges. Bins exclude the upper boundary except for the last bin. |
| `boxplot` | `groups: { label: string; values: number[] }[]` | `yAxis`, `references`, `showOutliers=true`, `colorByBox=false`. Tukey boxes: quartiles, median, whiskers at observed values within 1.5×IQR fences, and optional outliers. |
| `gauge` | `value: number` | `min=0`, `max=100`, `label?: string`, `unit?: string`, `format`, `thresholds`, `showNeedle=false`. |
| `barGauge` | `data: { label: string; value: number; min?: number; max?: number; unit?: string }[]` | Shared `min=0`, `max=100`, `unit`, `format`, `thresholds`. Item min/max/unit override shared values. |
| `stat` | `label: string`, `value: number \| string` | `unit`, `format`, `delta?: number \| string`, `deltaFormat?: (number) => string`, `trend?: "up" / "down" / "neutral"`, `sparkline?: number[] \| Point[]`. Trend derives from numeric delta; otherwise defaults to neutral. String values/deltas remain text; numeric delta gets a leading `+` when positive. |
| `heatmap` | `data: { x: string; y: string; value: number }[]` | `xLabels?: string[]`, `yLabels?: string[]` control category order; otherwise first appearance. `min`/`max` default to the observed domain; `format`, `showValues=false`. Missing cells have no inspected datum; the last entry for a repeated X/Y pair wins. |
| `map` | `series: { label?: string; data: { latitude: number; longitude: number; label?: string; size?: number }[] }[]` | `viewport?: { latitude: number; longitude: number; zoom: number }`, `sizeRange?: [number, number]` (default `[3, 12]` when sizes are present), `legend=false`. Use decimal degrees; zoom is normalized to 0–5. Omit viewport for the world view. `zoomFocus?: { latitude: number; longitude: number }` defaults to Europe (`{ latitude: 50, longitude: 10 }`) and sets the center only when zooming in from zoom 0. Coordinates are clamped to the bounds of the new zoom level. Further zooming preserves the current center, including after panning. Use `{ latitude: 0, longitude: 0 }` for a neutral target. Reset still restores `viewport` or the world view. No custom projection or map-layer prop. |
| `stateTimeline` | `rows: StateTimelineRow[]` | `states?: StateTimelineState[]`, `domain?: readonly [number, number]`, `xAxis?: { format?: (number) => string; label?: string }`, `legend=true`. Height defaults to `max(160, 38 + 24 * rows.length + 28 + (legend ? 24 : 0))` pixels. |

`Series` is `{ label?: string; data: Point[]; marker?: MarkerShape; lineStyle?: LineStyle }`.
`Point` requires numeric `x` and `y`. Optional fields are `size`, `errX`,
`errY`, `errXLow`, `errXHigh`, `errYLow`, and `errYHigh` (all numbers).
Error fields are relative magnitudes, not absolute bounds; asymmetric fields
override the symmetric error. `size` affects scatter markers only.
Marker shapes are `circle`, `square`, `triangle`, `diamond`, `plus`, `cross`.
Line styles are `solid`, `dashed`, `dotted`, `dashdot`. Per-series overrides win
over `autoVariant`. Non-finite coordinates are skipped.

`AxisOptions` supports `label?: string`, `format?: (value: number) => string`,
`ticks?: number` (suggested count, default 5), `scale?: "linear" | "log"`
(default linear), `minorTicks?: boolean` (default false), and optional exact
`domain?: [number, number]` comparison bounds. Existing tick positions and centered
numeric X labels stay unchanged by default. Opt in with `insetEndpointLabels: true`
to align numeric X endpoint labels inward and omit nice ticks within one interval
of exact bounds. This keeps long endpoint units inside compact plots; use it only
on axes that need this layout. See the snapshot section for domain validation.
For line and scatter charts, log axes exclude non-positive coordinates. `references` is an array of
`{ value: number; axis?: "x" | "y"; label?: string }`; the default axis is Y.
Categorical bars ignore X references. Use the
specific `domain`, `min`, or `max` options only where listed.

Gauge, bar-gauge, stat, and heatmap `format` callbacks take a number and return
text. Gauge/bar-gauge/stat `unit` is appended verbatim after formatting, so use
`unit=" ms"` with a leading space and do not repeat the unit in `format`.
Gauge and bar-gauge normalize reversed bounds, widen equal bounds by one,
and clamp the visual indicator while retaining the finite actual value.

`thresholds` is `{ value: number; label?: string; color?: string }[]`.
Finite thresholds sort ascending. Bar-gauge bands and inspection threshold
metadata use the first inclusive upper bound containing the clamped value,
or the last threshold when no upper bound matches. Gauge coloring additionally interpolates
between color stops at threshold values; it is not a discrete alarm-state API.
Omitted colors use the series palette. Compute application alarm status from
your own domain rules rather than inferring it from a painted color.

Timeline rows are `{ label, href?, tooltip?, intervals }`; each interval is
`{ from: number; to: number; state: string; label?: string; href?: string; tooltip?: string }`.
States are `{ state: string; label?: string; color?: string }`.
Use a consistent numeric unit for from/to/domain (hours, seconds, or epoch
milliseconds); dates are not parsed automatically. Format ticks and tooltip
values in the same unit. Only local absolute-path links beginning with `/`
are rendered; `//host`, external URLs, and script URLs are not accepted.
Row links navigate from the row label; interval links navigate from the region.

## Data and sizing

Set the chart height explicitly with `style={{ height: "14rem" }}` or an application class. The exception is `stateTimeline`, which derives its height from the row count. Axes inherit `currentColor`; series use the shared chart color variables.

Bar-gauge geometry grows to fit all rows in both direct charts and prepared
snapshots. Choose a matching CSS height when showing larger rankings.

Empty series render a visible **No data** state. Keep loading and query errors outside the component so they are not confused with an empty result: a chart inside a frame gets them from [`ChartExplorer` frame states](#frame-states).

`labels` localizes package-owned text such as the empty state, series fallback,
interactive region names, zoom controls, and reset controls. Pass labels from
the host when the application is localized; the component never reads the
browser locale during SSR.

Every non-empty chart supports inspection without a prop. Other marks keep
their original colors. Bar, histogram and box-plot charts lay a
light band behind the whole column (or row) of the inspected category, and the
pointer anywhere in that column keeps it, so moving within one column changes
nothing. A column's tooltip waits at the top of the plot. Single marks such as
pie slices, points and heatmap cells get a 2 px outline. Only the cell fill
varies with the value. The tooltip has a matching 1 px border and no shadow.
The SVG title names the mark when scripts are unavailable. During inspection
its text becomes the accessible label, so the browser shows only one tooltip.
Hover or tap a datum to show its values. A click or tap pins the tooltip and calls the optional
`onSelect` callback. Hover and focus never emit selection events. Escape,
focus leaving the chart, an outside tap, scrolling, resizing, and a data update
clear the inspection. In `Chart` and the explorer, a tooltip opened from the
keyboard stays while the page scrolls and follows its value, so focusing a
chart that the browser first scrolls into view keeps its tooltip;
`inspectChart` closes on every scroll. Map and timeline dragging does not select data.

Line inspection groups the actual values at the nearest X coordinate across
series. Scatter plots and maps inspect individual points. Histograms expose
the rendered bin boundaries and counts; the final bin includes its upper edge.
Box plots expose quartiles, whiskers, sample counts, and individual outliers.
Pie and donut percentages use the sum of the rendered positive values. Gauges
report the actual value even when the visual indicator is clamped to its range.

`onSelect` receives a `ChartSelection` containing `kind` and a renderer-owned
`datum`: its role, source `index`, optional `seriesIndex`, label, anchor, and
raw value fields. Histogram indices identify computed bins; box-plot outliers
identify observations within their source group. References belong to the
current data snapshot. Retain application IDs in your source records when an
action must survive sorting or replacement of that snapshot.

### How to customize

Give the chart a domain title with `title` where supported, or name it through
its kind's `labels` override. Use `tooltip` to return a `ChartTooltip` with a
title and labeled text rows, including units. The built-in tooltip preserves
supported renderer formatters: `xAxis.format` / `yAxis.format` on Cartesian
charts and `format` on gauge, bar-gauge, stat and heatmap charts. For gauge,
bar-gauge and stat, the kind's `unit` option is appended after `format`.
Sparklines, pies, donuts and maps can supply units through `tooltip`.
A `StatCell` trend takes the same formatter through `trendTooltip`.

The default tooltip uses the inherited UI locale. Custom tooltip output is
rendered as text. Each live chart example includes a formatter with domain
labels and units.

```tsx
<Chart
  kind="bar"
  data={[{ label: "Imports", value: 42 }, { label: "Exports", value: 28 }]}
  style={{ height: "14rem" }}
  onSelect={({ datum }) => setSelectedQueueIndex(datum.index)}
  tooltip={({ datum }) => ({
    title: datum.label,
    rows: datum.values.map((field) => ({
      label: "Jobs",
      value: String(field.value),
    })),
  })}
/>
```

Line charts expose the nearest point through pointer and keyboard inspection.
Maps with `interactive` use the supplied viewport as their reset point
and keep pan and zoom within geographic bounds.

State timelines use `StateTimelineRow` values containing bounded
`StateTimelineInterval` ranges. `domain` fixes the complete data range;
otherwise the chart derives it from the intervals. State definitions provide
visible labels and semantic colors. Row and interval `href` values remain
native links.

`StateTimelineChartOptions`, `StateTimelineDomain`,
`StateTimelineInterval`, `StateTimelineRow`, and `StateTimelineState` expose
the complete timeline contract for shared data builders.

## Tooltip and selection data

```ts
type ChartSelection = { kind: ChartKind; datum: ChartDatum };
type ChartTooltip = {
  title?: string;
  rows: readonly { label: string; value: string }[];
};
type ChartTooltipFormatter = (selection: ChartSelection) => ChartTooltip;
```

`ChartDatum`, `ChartSelection`, and the tooltip types are exported by
`@k2b/ui/charts/core`; the component types remain available from `@k2b/ui`.
The datum shape is:

```ts
type ChartDatum = {
  index: number;
  seriesIndex?: number;
  role: "point" | "item" | "bin" | "box" | "outlier" | "value" | "cell" | "interval";
  label?: string;
  anchor: [number, number];
  grid?: [number, number];
  values: { key: string; value: string | number; formatted?: string }[];
};
```

`values` is an array of named fields, not `datum.x` or `datum.y`. Find by key,
not array position. Optional fields may be absent. `formatted` preserves a
renderer formatter when available; raw `value` is for calculations and custom
units. Coordinates are not automatically timestamps or percentages.

| Kind / role | Index meaning | Value keys |
| --- | --- | --- |
| line/scatter `point` | `seriesIndex` → source series, `index` → source point | `x`, `y`; optional `size`, `errX`, `errY`, `errXLow`, `errXHigh`, `errYLow`, `errYHigh` |
| sparkline `point` | Original data index before filtering/sorting | `x`, `y`, optional point fields as above |
| bar `item` | Original item index | `value` |
| pie/donut `item` | Original slice index, including gaps from rejected slices | `value`, `percent` (0–100), `total` (sum of rendered positive values) |
| histogram `bin` | Computed bin index | `from`, `to`, `count`, `upperInclusive` (string `"true"` or `"false"`) |
| boxplot `box` | Source group index | `count`, `q1`, `q2` (median), `q3`, `whiskerLow`, `whiskerHigh` |
| boxplot `outlier` | `seriesIndex` → source group, `index` → original observation | `value` |
| gauge `value` | 0 | `value`, `min`, `max`, optional `threshold` (label or numeric bound) |
| barGauge `item` | Original item index | `value`, `min`, `max`, optional `threshold` |
| stat `value` | 0 | `value`, optional `delta` |
| stat `point` | Original history index | `x`, `y`, optional point fields |
| heatmap `cell` | Source data index of the last matching cell | `x`, `y` (category strings), `value` |
| map `point` | `seriesIndex` → source series, `index` → source point | `latitude`, `longitude`, optional `size` |
| stateTimeline `interval` | `seriesIndex` → source row, `index` → source interval | `state` (raw state key; visible name in `formatted`), `from`, `to`, `duration`; optional `detail` from interval tooltip or label |

`anchor` is in the containing SVG coordinate system, not CSS or viewport
pixels. `grid` is optional navigation metadata, not an application identifier.
Do not use either to look up source records. Indices are zero-based and refer
to the current input snapshot. Sorting/filtering performed by the renderer
does not renumber source indices. Bin indices describe derived data.

For a multi-series line, the tooltip formatter runs once per series point at
the inspected X; their outputs are grouped. It does not receive a combined
array. `onSelect` still emits one `ChartSelection`. A native timeline link
keeps navigation behavior instead of emitting an additional selection callback.

A domain-specific scatter tooltip can use raw values directly:

```tsx
<Chart
  kind="scatter"
  style={{ height: "14rem" }}
  series={[{ label: "Cached", data: [{ x: 50, y: 30 }] }]}
  tooltip={({ datum }) => ({
    title: datum.label ?? "Response latency",
    rows: datum.values.flatMap(({ key, value }) =>
      key === "x" ? [{ label: "Payload size", value: `${value} KB` }]
      : key === "y" ? [{ label: "Response time", value: `${value} ms` }]
      : []),
  })}
/>
```

Formatter and selection callbacks run in browser code. In an islands
app, define them inside the island; do not serialize functions through server
props. Pass serializable source data into the island. The SVG remains fully
server-rendered. Keep callbacks synchronous and free of render-time effects;
perform fetching or navigation in `onSelect`, not in the tooltip formatter.

## URL-owned ranges

`RangePicker` renders a small set of native range links. Each `RangeOption`
contains `value`, `href`, and an optional label. The selected value receives
`aria-current="true"`. `RangePickerProps<T extends string>` requires `value: T` and `options: readonly RangeOption<T>[]`. Optional props are `class`, `label?: string | null` (inherited “Window” caption; `null` hides it), and `ariaLabel?: string` (defaults to the caption or inherited range label). There is no `onChange`: each link navigates to its supplied `href`. Preserve unrelated URL parameters when building those links.

Use it beside a chart when the server owns the query window:

```tsx
<RangePicker
  value="24h"
  options={[
    { value: "1h", href: "?window=1h" },
    { value: "24h", href: "?window=24h" },
  ]}
/>
```

## Accessibility

Each non-empty chart has one tab stop for inspection. Arrow keys inspect data;
Home and End reach the first and last datum. Heatmaps navigate by row and
column, skipping absent cells. Enter selects the inspected datum; Escape closes
the tooltip. Empty charts have no tab stop or tooltip. Native timeline links
retain their link behavior.

On maps and state timelines, hold Alt with arrows, Home or End to inspect data.
With `interactive`, plain arrows pan; `+` and `-` zoom, and `0` resets the view.
Their named zoom and reset buttons remain separately reachable.

The accessible name uses the kind's explicit `labels` override, then a nonblank
chart `title`, then `label` for stat/gauge, then the kind's default UI message.
Tooltip values are associated with the focused chart through `aria-describedby`.
Native SVG titles provide a text fallback before browser code loads.

On phones, tapping pins the tooltip. Tap elsewhere or scroll to hide it.
Vertical scrolling stays native on ordinary plots; only maps and timelines
with `interactive` take over dragging for navigation.

Always provide the same conclusion in text. Do not make color, pointer hover, or the chart itself the only source of a status or exact value.

## Runtime

The complete SVG renders on the server and fits its container before JavaScript loads. Mounting in the browser and resizing keep the same chart geometry, so range navigation does not briefly show a smaller chart.

Cartesian plots fill the available width and height while labels and markers retain their size. At zoom zero, maps fit the complete world without cropping or distortion; shallow containers leave space on either side. Each zoom level doubles the geographic scale from that fitted world view, without changing the fitting mode. Zoomed content can use the full plot width and is clipped only at its edges. Titles and legends stay outside the geographic crop. Pies, donuts, and gauges preserve their aspect ratio. Load `@k2b/ui/styles.css` in the page head so this layout applies to the first frame.

Hover, focus, and selection only change inspection paint and the out-of-flow
tooltip. Renderer-owned anchors are transformed through the actual SVG matrix,
including logarithmic axes, nested map viewports, and responsive sizing.

Reactive data rebuilds the complete SVG. This suits dashboard polling and normal realtime updates, not frame-by-frame animation.

Tooltips, keyboard inspection and navigation require browser code. Render charts inside an island. A server-only chart has no tooltips, and the `chart-rendering` check fails for it. The SVG and native mark titles remain readable in the server response.

## Inspection without Solid

Use `@k2b/ui/chart-inspection` when your host renders core chart SVG itself,
for example in a sandboxed HTML document that cannot load a framework.
Raw SVG renderers are allowed only with `inspectChart`; the `chart-rendering` check enforces this with a file allow-list.
The module contains no Solid. The base stylesheet styles chart tooltips in HTML apps.
It keeps `<table class="k2b-chart__table" hidden>` after a chart hidden on screen
and prints it below the chart, breaking between rows with the header repeated.

```ts
import { inspectChart } from "@k2b/ui/chart-inspection";

// inspectChart(container, { kind, format, select?, cursor? })
// returns { invalidate, close, destroy }.
```

`kind` is the rendered chart kind. `format(selection)` returns a `ChartTooltip`
with an optional `title` and `rows: { label, value }[]` of strings.
Optional `select(selection)` receives click, tap, or Enter selections.
Optional `cursor` links line charts; import `createChartCursor` from the same module.

```ts
import { charts } from "@k2b/ui/charts/core";
import { inspectChart } from "@k2b/ui/chart-inspection";

const data = [{ label: "Jobs", value: 42 }];
// The inspector adds its tooltip to the container; keep the SVG in a child.
const plot = container.appendChild(document.createElement("div"));
plot.innerHTML = charts.bar({ data, inspect: true, width: 480, height: 280 });
const inspection = inspectChart(container, {
  kind: "bar",
  format: ({ datum }) => ({
    title: data[datum.index]!.label,
    rows: [{ label: "Completed", value: String(data[datum.index]!.value) }],
  }),
});

// After a redraw, replace only the SVG and refresh the datum metadata:
plot.innerHTML = charts.bar({ data, inspect: true, width: 480, height: 280 });
inspection.invalidate();
// On teardown:
inspection.destroy();
```

The markup must come from a core renderer with `inspect: true`.
Only valid `data-chart-datum` metadata participates. Tooltip content is inserted
as text. Inspection uses the same keyboard, pointer, pin, and close behavior as
`Chart`; see [Accessibility](#accessibility). The host gives the container its
role and accessible name, and loads `@k2b/ui/styles.css` for the tooltip and
inspection paint. Use the `k2b-ui` scope and `k2b-chart` container class.
The inspector adds a keyboard entry point if no `tabindex` exists and removes
it on teardown. `close()` dismisses inspection; `invalidate()` refreshes datum
metadata after a redraw; `destroy()` removes the listeners and added elements.

## Example

```tsx
<Chart
  kind="line"
  style={{ height: "14rem" }}
  series={[
    {
      label: "Requests",
      data: [
        { x: 1, y: 42 },
        { x: 2, y: 51 },
        { x: 3, y: 47 },
      ],
    },
  ]}
  xAxis={{ format: (value) => `${value}h` }}
  yAxis={{ format: (value) => `${value} req/s` }}
  legend
  smooth
/>
```

```tsx
<Chart
  kind="map"
  style={{ height: "16rem" }}
  series={[
    {
      label: "Requests",
      data: [
        { latitude: 52.52, longitude: 13.405, label: "Berlin" },
      ],
    },
  ]}
  interactive
/>

<Chart
  kind="stateTimeline"
  rows={[
    {
      label: "Worker",
      intervals: [
        { from: 0, to: 4, state: "ok", tooltip: "Succeeded" },
      ],
    },
  ]}
  states={[{ state: "ok", label: "Healthy", color: "#10b981" }]}
  domain={[0, 10]}
  interactive
/>
```

## Explore data with ChartExplorer

`ChartExplorer` presents one chart, a sortable table, copy action and selection
Paper. `createChartExplorer` owns loading and shared selection for **one or more**
charts. `ChartExplorerControls` adds the optional dimension slider, series filter
and reference actions. All three work in Solid applications; they are not a
Vanilla-JS widget that attaches itself to arbitrary HTML.

Use the ordinary `Chart` for a small reactive plot or local map/timeline pan and
zoom. Explorer snapshots support inspection and selection for every chart kind;
their map/timeline viewports remain snapshot-owned.

### Prepare geometry and identify records

`prepareChartSnapshot(options: ChartRenderOptions, inspection)` returns a
`ChartSnapshot`. This function runs in the server or browser runtime. An SSR app
calls it on the server and sends only the result to its island. A client dashboard
can call it locally. Its options are the renderer's `kind` and data/options, not
component props: `style`, `class`, `labels`, `selected`, `onSelect`, `tooltip` and
`interactive` are deliberately excluded. Inspection is always enabled.

| Inspection option | Contract |
| --- | --- |
| `key(selection)` | Required unique, nonempty mark key. Indices locate source inputs but are not durable keys. |
| `rowKey(selection)` | Optional nonempty row key; defaults to `key(selection)` for one-to-one data. Multiple marks may share a row key. |
| `tooltip(selection)` | Required synchronous `ChartTooltip` formatter. Return meaningful labels, units and formatted strings. |
| `reference(selection)` | Optional boolean; renders reference scatter points and bars hollow in their series color. Does not calculate or pair comparison values. |

```ts
type ChartSnapshot = {
  kind: ChartKind;
  svg: string;
  width: number;
  height: number;
  stretch: boolean;
  marks: readonly {
    key: string;
    rowKey: string;
    datum: ChartDatum;
    tooltip: ChartTooltip;
    reference?: boolean;
  }[];
};
type ChartExplorerRow = { key: string };
type ChartExplorerData<T extends ChartExplorerRow = ChartExplorerRow> = {
  chart: ChartSnapshot;
  rows: readonly T[];
};
type ChartExplorerCharts = Readonly<Record<string, ChartExplorerData>>;
type ChartExplorerRequest = {
  step?: string;
  visibleKeys?: readonly string[];
  referenceStep?: string;
};
type ChartExplorerSnapshot<C extends ChartExplorerCharts> = {
  request: ChartExplorerRequest;
  charts: C;
};
```

Each row describes one selectable entity. Its key is unique within its chart.
Each mark key is also unique within its chart, and every `mark.rowKey` must resolve
to a row. A row may have no mark, for example a missing observation. Selection
highlights **all** marks of that row; tooltips still describe the individual mark.
The same row key in different charts links the same entity, not equal values or a
causal relationship. Different charts retain their own inferred row types.

For comparison, use one row such as
`{ key: "cached:40", current: 30, reference: 24 }`. Give its two marks distinct keys
`cached:40:current` and `cached:40:reference`, both with `rowKey: "cached:40"`.
The table and copy output contain one row, independent of mark order. There is no
implicit deduplication or aggregation in the explorer.

Treat snapshots as immutable trusted renderer output. Never accept arbitrary
user-supplied SVG for `chart.svg`. Across SSR/JSON boundaries, row data must also be
serializable; TypeScript row types alone do not enforce JSON serialization. Layout
uses a fixed logical width of 480 and height of 280, except row-derived timeline
height. CSS sizes the SVG in the server HTML without measuring/rebuilding it.

### One controller for local and remote data

```tsx
import { createChartExplorer, ChartExplorer, ChartExplorerControls,
  prepareChartSnapshot, type ChartExplorerRequest } from "@k2b/ui";

const initialRequest = { visibleKeys: ["imports", "exports"] };
function buildSnapshot(request: ChartExplorerRequest) {
  const source = [{ key: "imports", label: "Imports", jobs: 42 },
    { key: "exports", label: "Exports", jobs: 28 }];
  const rows = source.filter(row => !request.visibleKeys || request.visibleKeys.includes(row.key));
  const chart = prepareChartSnapshot({ kind: "bar", colorByBar: true,
    data: rows.map(row => ({ label: row.label, value: row.jobs,
      colorIndex: source.findIndex(item => item.key === row.key) })),
    yAxis: { domain: [0, 60] },
  }, {
    key: ({ datum }) => rows[datum.index]!.key,
    tooltip: ({ datum }) => ({ title: rows[datum.index]!.label,
      rows: [{ label: "Jobs", value: String(rows[datum.index]!.jobs) }] }),
  });
  return { request, charts: { queues: { chart, rows } } };
}

export function QueueDashboard() {
  const initial = buildSnapshot(initialRequest);
  const explorer = createChartExplorer({ snapshot: () => initial,
    load: buildSnapshot,
  });
  return <>
    <ChartExplorerControls explorer={explorer} title="Queue dashboard"
      series={[{ key: "imports", label: "Imports", color: "var(--stdlib-chart-c1)" },
        { key: "exports", label: "Exports", color: "var(--stdlib-chart-c2)" }]} />
    <ChartExplorer title="Completed jobs" data={explorer.snapshot().charts.queues}
      selectedKey={explorer.selectedKey()} onSelectedKeyChange={explorer.select}
      columns={[{ id: "queue", label: "Queue", value: row => row.label },
        { id: "jobs", label: "Jobs", value: row => String(row.jobs), sortValue: row => row.jobs }]} />
  </>;
}
```

The initial object and every loaded response must contain exactly the configured
chart IDs. Types preserve those names and each chart's row type; do not widen the
initial charts to `Record<string, …>` if their names are known. Rows/marks are
validated before adopting a response. All charts update together.

`ChartExplorerOptions<C>` requires `snapshot: () => ChartExplorerSnapshot<C>` and
`load: (request, signal) => ChartExplorerSnapshot<C> | Promise<ChartExplorerSnapshot<C>>`.
Create the controller in a Solid owner. The initial snapshot is displayed without
a fetch. Replacing the snapshot accessor's result cancels pending work, clears the
error and adopts the replacement. Chart IDs cannot change during its lifetime.

Optional `request: () => ChartExplorerRequest` enables controlled filters and
requires `onRequestChange(request)`. `setRequest` then emits a proposal; loading
starts when the owner updates that accessor. Without controlled filters,
`setRequest` starts loading and optionally notifies `onRequestChange`. A controlled
request differing from the supplied snapshot is loaded after mounting. Keep them
equal for coherent initial SSR output. Replacements reapply controlled filters.

Optional `selectedKey: () => string | null` enables controlled selection and
requires `onSelectedKeyChange(key)`. Without it, selection is internal and starts
at `null`. Unknown keys are ignored. Internal selection clears when its row is
absent from every chart; controlled selection is not overwritten, but absent rows
are not highlighted. The owner decides when to clear a controlled key.

| Controller member | Behavior |
| --- | --- |
| `snapshot()` | Last successful complete snapshot. |
| `desired()` | Filters currently being requested; may differ from displayed filters. |
| `loading()` | Whether a request is pending. |
| `error()` | Original `Error` or `null`; non-Error rejections are wrapped with `cause`. |
| `selectedKey()`, `select(key)` | Read/propose entity selection, or clear with `null`. Selection does not filter or fetch. |
| `setRequest(next)` | Replace requested filters; returns `void`. Equal displayed filters reuse existing data. |
| `refresh()` | Force a fresh load of the desired filters, even when unchanged. Returns `Promise<void>`. |
| `retry()` | Force another attempt for desired filters; same return contract as refresh. |
| `pinReference()` | Set reference to the displayed step; no-op without a step. |
| `clearReference()` | Remove the reference while retaining other desired filters. |

Omit `step` when there is no dimension. Omit `visibleKeys` for no series filter;
`[]` explicitly hides all series. Keys must be nonempty and unique. A reference
requires a current step. Filters compare series as sets. `setRequest` replaces the
whole request, so spread `explorer.desired()` when changing only one field.
Additional domain filters, permissions, source queries and aggregation remain
application-owned; change those dependencies and call `refresh()` as needed.

Every new load aborts superseded work; stale responses are ignored even when the
loader ignores the signal. Forward the signal to `fetch`. Invalid responses and
loader errors retain every previous chart and set `error()`. Request promises
settle after handling failures; they do not rethrow loader errors. Read `error()`
for the outcome. Invalid caller-supplied request keys are programming errors and
throw. Disposal aborts work; refresh after disposal does not load.

### Chart presentation and controls

| `ChartExplorerProps<T>` | Contract |
| --- | --- |
| `title`, `data`, `columns` | Required heading, `ChartExplorerData<T>` or `{ rows }`, and nonempty columns with unique nonempty IDs. Without a prepared `chart`, `children` draws the chart view, such as a live `<Chart>`; the table and Copy data still come from the typed rows. |
| `request`, `asOf`, `range`, `onRetry` | Optional [frame states](#frame-states): the latest read, kept apart from the rows on screen. |
| `inset` | Optional padding of the frame around the explorer, such as `"1rem"`, or block and inline as in CSS `padding`, such as `"14px 16px"` for a dashboard panel. The table view then reaches the frame's left, right and bottom edges without its own border, and the frame keeps its height. Pair it with `renderDetails={false}`. |
| `selectedKey`, `onSelectedKeyChange` | Optional controlled row selection. Omit key for local selection. A missing local row never clears a sibling's controlled selection. |
| `view`, `onViewChange` | Optional controlled `"chart" \| "table"`. Otherwise, `defaultView` initializes local view; default `"chart"`. |
| `charts`, `chart`, `onChartChange` | Optional `{ id, label }[]` for several charts of the same rows. The switcher then lists each chart and the table instead of Diagram and Table. `chart` names the chart that `data` holds; a pick calls `onChartChange(id)` and switches `view` to `"chart"`, and the owner passes that chart's data. Keep `data.rows` the same rows for every chart so selection, sorting and Copy data stay put while switching. |
| `controls` | Optional JSX between the header and the viewport, such as `ChartFilterControls` with `compare`. It is part of the block: give it a fixed layout so a change of filter or pin never moves the viewport. |
| `tableRows` | Optional number of rows the table renders, in the current sort order. A note inside the viewport names the shown and total rows; sorting and Copy data use every row. Use it for datasets that are larger than a readable table, such as more than 100 rows. |
| `sort`, `onSortChange` | Optional controlled `DataTableSort \| null`. Otherwise `defaultSort` initializes local sort; default `null`. |
| `renderDetails` | Optional row renderer replacing the DescriptionList inside the selection Paper. `false` hides the whole local detail area, for a parent-owned shared Paper. |
| `description`, `class` | Optional JSX below the heading and extra root class. |
| `actions` | Optional owner actions in the header before Copy data, such as a button that shows the query behind the chart. Keep them icon-sized. The actions move below the title only when the title itself does not fit beside them; a long description wraps in the space the title leaves, so explorers side by side keep one header layout. |
| `headerControls` | `"explorer"` (default) or `"owner"`. With `"owner"` the owner's `actions` are the header's only controls: the explorer leaves out its Copy data and view switcher, as a chart in a chat answer whose copy, large view and data come from its frame. |
| `headingLevel` | Level of the title heading, `2`–`6`; default `3`. Use one level below the surrounding heading, for example `4` for charts under a group's `h3`. |
| `cursor` | Optional shared `ChartCursor` for a line snapshot. Same matching and lifecycle as `Chart.cursor`; table mode does not participate. |
| `height` | CSS viewport height; default `"18rem"`, or content height for a calendar snapshot, shared by chart and scrollable table. |
| `legend` | Optional `ChartLegendEntry[]` (`{ label, color, style?, reference? }`, `color` is the palette index 0–7). Shows the series names as a wrapping list below the chart, inside the same viewport height, and only in chart view. The chart keeps at least 60% of the height; a longer legend scrolls in the rest. Prepare the snapshot with `legend: false` and pass the names here: the renderer's legend is one SVG row and runs out of a stretched phone-width chart. `style` `"dashed"` or `"dotted"` shows a line swatch; `reference` shows a hollow swatch like the comparison marks. |
| `empty` | Optional JSX shown in the viewport without rows; default **No data**. With `request`, write one sentence that says why, such as "No newsletter was sent in this period." The header and height stay in place. |

### Frame states

A dashboard panel shows its title at once and keeps one fixed place while its
data loads, is empty, fails or goes stale. Pass the host's latest read as
`request` and keep it apart from the rows on screen:

| What the host has | What the explorer shows |
| --- | --- |
| `request.status: "loading"`, no rows | Subtitle **Loading …**, bars of a skeleton in the viewport. |
| `request.status: "idle"`, no rows | A small filter illustration above the `empty` sentence. |
| `request.status: "error"`, no rows | A retry illustration and **The data could not be loaded.** The next line gives `request.reason` or **Range and view stay as they are.** Pass `onRetry` to append **Try again** as an inline action. |
| `request.status: "error"`, rows | The rows stay. Only the subtitle line turns into **As of {asOf} · Refresh failed · Try again**. |
| `request.status: "loading"`, rows | The rows stay; while `request.requestedRange` differs from `range` the subtitle says **Loading {requestedRange} …**. |

The explorer, Balance Flow and dashboard panels share the illustration, type
and inline action of a placeholder. The drawing occupies up to 96 × 72 px
and makes room for longer messages. A compact dashboard panel keeps its
single line. An explicit `emptyIcon` overrides the empty illustration.

With `request` the subtitle (`description`) is one reserved line that never
wraps, the view controls keep their place while there is nothing to view, and
the viewport keeps `height` in every state, so nothing moves on desktop or
phone. `asOf` is text the host formats in its own time zone, such as
`"09:12"`, so the server and the first browser render agree. Without
`request` nothing changes.

```tsx
<Paper class="p-4">
  <ChartExplorer
    title="Opens and clicks per month"
    description="Share of recipients"
    inset="1rem"
    renderDetails={false}
    request={{ status: query.loading ? "loading" : query.error ? "error" : "idle" }}
    asOf={query.readAt}
    onRetry={query.refetch}
    empty="No newsletter was sent in this period."
    data={{ rows: rows() }}
    columns={columns}
  >
    <Chart kind="bar" style={{ height: "100%" }} data={bars()} />
  </ChartExplorer>
</Paper>
```

```ts
type ChartExplorerColumn<T> = {
  id: string;
  label: string;
  value: (row: T) => string;
  render?: (row: T) => JSX.Element;
  sortValue?: (row: T) => string | number | null;
  align?: "left" | "center" | "right";
};
```

`value` is plain text for copy and default details. `render` optionally customizes
the table cell, such as a current value with a muted reference and change below.
Include the same reference information in `value` so copying remains complete.
A custom first cell owns its content, including links or buttons; the row still
supports selection with Enter or Space. Default first cells have a selection button.
`sortValue` opts into sorting: finite numbers compare numerically, strings use the
inherited locale, and nulls stay last in both directions. Default click order is
ascending, then descending. Sort and view changes never load data. Controlled props
stay owner-owned until the corresponding value is updated. Sorting only rearranges
the supplied rows; copy includes all rows in that order, not just the scroll window,
as escaped tab-separated text with column headings. Copy data prefixes text and
headings starting with `=`, `+`, `-`, `@`, tab or carriage return with an apostrophe
to guard spreadsheet formulas, then quotes tabs, carriage returns, newlines and
quotes. Only plain formatted numbers, currencies and percentages skip the
apostrophe. The copied string determines this, regardless of `sortValue(row)`;
values with units or compact suffixes stay text. Clipboard failures appear inline.

`ChartExplorerControlsProps<C>` requires `explorer` and `title`; optional `steps`
are ordered `{ key, label }` entries, optional `series` entries are
`{ key, label, color }`, and `dimensionLabel` defaults to the inherited range label.
Option keys must be nonempty and unique within each list.
The slider is omitted without steps and disabled with fewer than two. Reference
buttons appear only with configured steps and a displayed step. A multi-select
series menu supports an empty selection; Reset restores all configured series.
Series colors must match the renderer palette. During loading, a reserved spinner
before the reference buttons appears after 200 ms; buttons do not shift. The
accessible status names the old displayed step. Failures expose Retry. Pinning is
disabled while loading, on failure, or when the displayed step is already pinned.

`ChartFilterControlsProps` requires `request`, `displayedRequest` and `onRequest`.
Optional `steps` and `series` use the same entries as above; `dimensionLabel`
and `seriesLabel` name the slider and filter. Set `compare` to show a comparison
pin when there are steps. It pins the requested step through `onRequest`, and
clicking the pinned label clears `referenceStep`. The pin is disabled with
`disabled`, or when there is no requested step to pin. `failed` and `onRetry`
show the failure and retry action; `displayedRequest` names the previous data.

For a shared Paper, set `renderDetails={false}` on the chart components and read
`explorer.selectedKey()` and the matching rows in `explorer.snapshot().charts` in
the parent. Use a single shared selection action, with clearly named metrics.

### Several charts of one dataset

When the reader should look at the same rows in different ways, give one
`ChartExplorer` several charts instead of stacking explorers. Build every chart
and the table rows from the same request in one `createChartExplorer` snapshot,
keyed by chart id plus an entry for the table, and pass the entry of the current
pick as `data`. The filters in `controls` change all charts at once, and the
selection is a row key, so it stays on the same row in every chart and the table.
The viewport keeps its height for every chart and the table.

```tsx
const explorer = createChartExplorer({ snapshot: () => initial, load: buildLocally });
const [chart, setChart] = createSignal("orders");
const [view, setView] = createSignal<"chart" | "table">("chart");

<ChartExplorer
  title="Orders by region"
  charts={[{ id: "orders", label: "Orders" }, { id: "basket", label: "Average basket" }]}
  chart={chart()} onChartChange={setChart} view={view()} onViewChange={setView}
  data={explorer.snapshot().charts[view() === "table" ? "table" : chart()]}
  selectedKey={explorer.selectedKey()} onSelectedKeyChange={explorer.select}
  tableRows={100} columns={columns}
  controls={<ChartFilterControls request={explorer.desired()} displayedRequest={explorer.snapshot().request}
    steps={years} series={regions} compare onRequest={explorer.setRequest} />}
/>
```

Set `compare` on `ChartFilterControls` to include the comparison pin. The slider
spans the block; the series filter and pin share the row below without wrapping.
The pin label truncates with an ellipsis, so pinning or unpinning keeps the same
row height down to a 320px block. The slider label, the step name and the filter
label keep one line and truncate too; next to the pin the filter takes at most
half the row. The step name keeps the width of the longest step name, up to 40%
of the row or 10rem, so the slider never resizes while stepping. Keep series
slots stable while filtering, as described under comparison semantics, so a hidden series never recolors the others. The live
example "One dataset, several charts" filters regions, steps through two years
and pins one year as a dashed reference.

### Synchronized inspection

Create one cursor per group in the Solid component owner and pass it to each
`Chart` or `ChartExplorer`. Do not create it inside a reactive expression or pass
it through an SSR JSON boundary. The server still renders complete SVGs; the
client cursor only coordinates inspection. Independent groups use separate cursors.

```tsx
import { Chart, createChartCursor } from "@k2b/ui";

const cursor = createChartCursor({
  formatX: (timestamp) => new Date(timestamp).toISOString(),
});

<Chart kind="line" series={latency} cursor={cursor} />
<Chart kind="line" series={requests} cursor={cursor} />
// Existing server-prepared explorer data works with the same cursor:
<ChartExplorer title="Errors" data={errors} columns={columns} cursor={cursor} />
```

`createChartCursor({ formatX? })` returns a controller to pass as `cursor`.
`formatX` optionally formats the shared numeric X value as each tooltip's heading.
Use the same X units in the group, for example, Unix milliseconds. Chart sizes,
Y domains and Y units may differ. Existing `tooltip` formatters and snapshot
`marks[].tooltip` provide the rows; return only the metric rows when `formatX`
already supplies the time heading. Series colors are taken from the chart.

The active plot snaps to its nearest sample. Other charts match that exact X;
there is no interpolation or nearest-value substitution across gaps. Missing
series values appear as `—`. A chart with no matching sample hides its tooltip
and guide rather than showing a value from another time. Entirely absent series
have no metadata and are omitted. Use aligned samples for a continuous shared
cursor, as the monitoring showcase does.

Each participating chart shows a vertical guide at its own matching data point.
A horizontal guide follows the pointer only in the active plot. Pointer movement
is restricted to the plot, excluding axes and legends. Arrow keys also share the
inspected X value; Escape or leaving the active chart dismisses inspection.
Existing click/tap selection and tooltip pinning remain separate from transient
hover. On touch screens a tap pins the inspected X and moves every linked chart to
it; a drag scrolls the page instead of scrubbing, so a group of charts never traps
the scroll. Updating or unmounting the active chart clears the shared cursor; updating
a follower rechecks the current X against its new data. Hover never changes
selection, reference, sorting, filters, or URL state.

### Three integration paths

- **Client dashboard:** build the initial snapshot from local data and let `load`
  synchronously rebuild it. The second live example maps two synthetic delivery routes over thirteen time steps and
  no data endpoint. A fully client-rendered Solid entry can render the same
  component; its initial builder runs in the browser.
- **SSR app:** build initial snapshots on the server and pass serializable data
  into an island. Define `load` and UI callbacks inside that island. Its loader
  fetches an application-owned endpoint that validates filters, enforces access
  and calls the same server builder. The first example parses filters from the
  URL before SSR; controlled filters preserve them through history and reload.
  View and sort props can similarly be bound to an application's router.
- **Static report:** prepare a deliberately bounded set of snapshots at build
  time. `load` finds the matching embedded snapshot without fetching or rendering.
  The third example contains 224 states: seven times, eight reference choices
  (including none), and four series subsets. Precomputing arbitrary combinations
  grows exponentially; use local computation or a server loader beyond such a
  small explicit domain.

The explorer does not provide a router, HTTP endpoint, database, automatic polling,
or table pagination. It is intended for bounded chart datasets. Keep datasets and
updates bounded for both SVG rendering and local table processing; use the
application's data access layer for larger collections.

### Comparison semantics

Use identical units and explicit axis domains containing both periods. Retain
series slots for line/scatter/map and explicit `colorIndex` for colored bar items
so filtering does not recolor entities. For bars, place current/reference marks
adjacently. For line comparisons, use separate series with `lineStyle: "dashed"`;
the reference callback does not restyle line paths.

Missing observations stay missing. A zero reference permits an absolute difference
but no percentage change. The SSR example intentionally includes missing data at
11:00 and zero requests for cached 10 KB at 08:00. Bar value labels make those
zeros visible instead of looking like missing bars. Comparison arithmetic and
formatted change text belong to the data builder, not the generic controller.

### Compose a prepared chart or filter surface

`ChartSnapshotView` and `ChartFilterControls` are public composition primitives
for hosts that already own validated data and loading. Import them from
`@k2b/ui`. Prefer `ChartExplorer` for the complete chart/table surface.

`ChartSnapshotView` accepts `snapshot: ChartSnapshot`, required
`selectedKey: string | null`, required `onSelect(key: string)`, optional
`cursor: ChartCursor`, and optional `style: JSX.CSSProperties`. Only pass output
from `prepareChartSnapshot`; never accept arbitrary SVG from a script or network
response. Selection uses the snapshot row keys. Its viewport is snapshot-owned.

`ChartFilterControls` accepts `request`, `displayedRequest`, `onRequest`, optional
`steps: {key,label}[]`, `series: {key,label,color?}[]` (pass `color` only when
the chart colors that series that way; without it the filter shows no swatch),
`dimensionLabel`, `seriesLabel`
(the filter chip's label, default **Series visibility**; name the column the series come from), `disabled`,
`failed`, and `onRetry`. It does not load data. Keep the displayed request tied to
the last committed snapshot while a new desired request is pending. Its exported
`ChartFilterControlsProps` type describes the same contract.

## Country map

`CountryMap` shades countries on a world map by one value and names the same
numbers in a ranked list. Import it from its own entry, because the country
shapes add about 90 KB; it makes no network request.

```tsx
import { CountryMap } from "@k2b/ui/country-map";

<CountryMap
  label="Visitors by country"
  data={[
    { code: "DE", value: 1240 },
    { code: "FR", value: 410 },
    { code: "SG", value: 35 },
  ]}
/>
```

`code` is an ISO 3166-1 alpha-2 code. Names follow the inherited locale. Pointing
at or tapping a country shows its value and share below the map; the list keeps
every number readable without a pointer. Countries too small for a shape appear
as dots; Antarctica appears only in the list. Values that are not positive finite numbers and invalid codes are left
out. With no data the neutral map stays; the host shows its own empty message.
Use `format` for units and `limit` to change how many countries the list names.

### Line outlooks and reference marks

Line annotations (`forecast`, `zero`, `threshold`, `marker`) opt in to the detailed line presentation, including cursor values. Use `legendValues: true` to enable cursor values alone. Existing line descriptions keep their original drawing, legends and tooltips.

A line can add `forecast: {from, band?}` without changing existing saved JSON. The Chat tool accepts `y: null` only when `forecast`, `zero: true`, `threshold`, `marker` or `legendValues: true` enables line details; scatter and lines without these options still require numeric Y values. `from` is an existing X coordinate in the first series; ISO dates are accepted in portable JSON. The line is dashed from that coordinate. Optional `[lower, upper]` bounds belong to the first series, ordered by X from `from`, and have exactly that suffix's length. Lower bounds cannot exceed upper bounds. A missing observation remains a gap in both the line and its forecast band. An isolated observation keeps a visible point and a narrow confidence band.

Use `zero: true` to include zero and tint the area under zero red. `threshold: {value, label}` draws a labelled dashed warning line, and `marker: {at, label}` marks a coordinate such as Today. Labels come from the application; a marker must be inside an explicit `xAxis.domain`. Forecast tooltips keep the existing title and value/error rows and append their lower and upper bounds. `step: "before" | "after"` adds steps; existing smooth and area options remain available. The legend starts at `marker.at` when a marker is present; otherwise it starts at the latest X. Inspection replaces that resting value, with a dash for a missing observation. Both forecast bounds follow the line’s interpolation (`smooth`, straight or explicit steps). Every portable line with ISO dates (or an explicit date format) uses UTC calendar ticks over the exact data range, so its first date label is never one before its first value; supplied `xAxis.domain` bounds are preserved. The pure renderer accepts the existing `timeAxis: {timeZone, locale?}` option for detailed lines too. Edge date labels of a detailed line point into the plot to stay clear of Y ticks. The threshold label sits in the upper plot margin so the line and band stay clear. Hover, keyboard and tap share the same inspection state. Outlooks keep full number labels readable at phone width.

## Treemap and Pareto

`Chart.Treemap` accepts `groups: string[]` and `data: {label,group,value}[]`.
Every group exists in `groups`; values are finite and nonnegative. Squarified
cells preserve value proportions. Color identifies the group and the wrapping
legend names it (`legend={false}` hides it). Labels and values print only when
both fit; the tooltip and table keep every item, including zero-valued items.

`Chart.Pareto` accepts `labels: [current, previous]` and
`data: {label,value,prev,rest?}[]`. It ranks current values descending and places a
category flagged with `rest: true` last. The label stays free text, supplied and localized by the author; an unflagged `Rest` has no special meaning. Solid bars show current values; hatched bars show
the previous period. The cumulative line uses the percentage axis below;
the absolute value axis is above. The dashed 80% line marks concentration.
Both periods must be nonnegative. A zero previous value or zero total shows
an undefined percentage as an en dash.

Both kinds support portable number `format`, explicit BCP 47 `locale`, and
measured `displayWidth` for app frames. Locale overrides the inherited provider.
Arrows inspect items, Enter selects and Escape dismisses; tap uses the same
inspector. Hover outlines one treemap cell or adds a quiet Pareto row band.
Keep the host's fixed content height across loading, empty, error/retry and
stale-subtitle states. The live chart catalog demonstrates both kinds.

## Sankey flows

`Chart.Sankey` and `kind="sankey"` accept `nodes: {id,label,tone?}[]` and
`links: {source,target,value}[]`. IDs are unique, endpoints exist, values are
positive and the graph has no cycles. Invalid JSON is rejected before drawing.
Stages follow the longest path from a source. A node's value is the larger of
incoming and outgoing totals; unused capacity remains visible. Each band uses
its source node's color; a muted source uses the target color. An explicit
`legend: {tone,label}[]` names color meanings and wraps. Optional `format`, `locale` and
`displayWidth` control presentation. Explicit locale takes precedence.

The plot keeps at least 620 px, starts at the sources and scrolls horizontally on narrow screens.
Small flows stay visible; colliding node labels are available in the tooltip. Long node names wrap at word boundaries to two lines when the node has enough height. Names that still do not fit end in an ellipsis; the tooltip and accessible SVG title retain the complete name.
Hover strengthens one band without dimming others. Arrows inspect nodes and
links, Home/End jump, Enter pins and Escape dismisses; tap shares this behavior.
Use the host's fixed-height loading, empty, error/retry and stale-subtitle states.
Plain SVG hosts pass `nav: sankeyInspectionNavigation` (from `@k2b/ui/charts`) to `inspectChart` for node-first keyboard traversal and scroll reveal. The newsletter showcase includes converging and diverging flows.

## Named scatter points and bubbles

Use `Chart.Bubble` (`kind: "bubble"`) to compare two numeric measures for named observations. Set `groups`,
`data: [{label, group, x, y, size?}]`, `xLabel` and `yLabel`. Omitting `size` gives named scatter points;
`Chart.Scatter` keeps its existing series contract. Bubble area follows `size` and radius follows its square root.
Sizes must be nonnegative and every point must name a declared group. A zero-size observation remains in the table.

Names appear only where they fit without overlapping another name or point. Every observation remains available
through the tooltip, keyboard and table. `averages: true` adds two guides explicitly labelled **Unweighted average**:
every observation contributes equally, regardless of bubble size. `size` belongs to each point, not to the chart. `sizeLabel` names the area measure. Narrow or short drawings reduce bubble radii together so every point remains inside the plot; the area ratios stay unchanged. Average labels have their own space above the Y-axis title. Below 200px drawing height, the numeric average row is available in the accessible SVG title; the unweighted-average label stays visible.

JSON accepts `xFormat`, `yFormat` and `format` as number-format descriptions; typed props take formatter functions
(`xFormat`, `yFormat`, `sizeFormat`). Explicit `locale` wins over the inherited UI locale. Measured hosts forward
`displayWidth`; the server and initial browser drawing use identical geometry.

## Radar charts

`Chart.Radar` (`kind: "radar"`) takes 3–8 `axes`, one positive `max`, an optional shared `unit`, and up to four
`series: [{label, data: number[]}]`. Every series has one value per axis, between zero and the shared maximum.
All axes use that same unit and maximum; use another chart when the axes measure different units.

Hover or tap an axis to compare every series there. Arrow keys, Home and End move across axes; Enter selects,
and Escape closes inspection. Selection has a stronger outline than hover. Both kinds keep all other marks
visible and use the shared loading, empty, error/retry and stale frame states.

## Waterfall charts

Use `kind="waterfall"` to explain how ordered changes connect an opening
balance to a closing balance. Pass `start: { label, value }`,
`steps: { label, value }[]` and `end: { label }`. The closing balance is
calculated; callers cannot supply a conflicting total. Negative balances
and changes that cross zero are supported. All inputs and cumulative balances
must be finite. A missing change is rejected rather than treated as zero.

Totals rest on zero in a neutral colour. Inflows use `--k2b-flow-in-mark`
and ↙; outflows use `--k2b-flow-out-mark` and ↗. Without flow tokens,
the pure renderer retains turquoise and violet fallback colours. Connectors join running balances.
Tooltips name the direction (In/Out), show the unsigned amount and the balance
after each step. Opening and closing totals show only Balance, using the inherited locale. Phone labels are thinned, while the closing label always remains visible inside the right plot edge;
every complete label remains in inspection and the data table.

`renderWaterfallSvg({ ...options, width, height, inspect: true })` and
`waterfallLayout(options, { width, height })` from `@k2b/ui/charts` expose the
same pure drawing and calculation; both are also available from `@k2b/ui/charts/core`.
`Chart.Waterfall` renders the same options as the `kind` discriminator. Measured
hosts pass `displayWidth` in CSS pixels; other hosts use the phone-safe default.
Values print when bars have at least 46 CSS pixels and the text fits its slot. SVG marks carry their paint attributes,
so server, PDF and app-frame hosts do not require `.k2b-ui` to see them.
Portable JSON accepts `format: { style: "currency", currency: "EUR", decimals: 0 }`;
the component and renderer accept a `format(value)` function.

## Calendar heatmaps

`Chart.Calendar` (or `Chart.Heatmap` with `layout="calendar"`) accepts `data: ["YYYY-MM-DD", number | null][]`
and `scale="sequential" | "diverging"`. Existing categorical heatmaps keep
their `{x,y,value}` data unchanged. Dates must be valid and unique; missing
days and null values remain gaps. The date span is limited to three years. Weeks are columns; the locale sets the first weekday, with Monday as the fallback.

The color scale includes every observation. Diverging values use turquoise
for positive and violet for negative values, with zero neutral. Phone charts
open at the newest weeks in the server frame, before JavaScript runs. Month names use a separate year row, so short partial months do not hide the next month. Left/right inspect a week; up/down inspect a day.
Home/End jump, Enter pins and Escape dismisses. The exact date and value are
also available in the table. Optional `locale` takes precedence over the UI
provider, and `format` formats values. `label` names their unit. Diverging values read “more in” or “more out” without a sign. Square cells grow with the available width from 14px to a maximum of 32px, aligned to the left. The drawing height follows its seven rows and legend. Horizontal scrolling starts only when the minimum cells do not fit. `ChartExplorer` uses this content height when its first frame includes a calendar snapshot, and retains that reserve if a request later omits the snapshot. For a first load with only `{rows: []}`, it keeps its standard 18rem frame when data arrives. Provide a snapshot prepared from the known date span (null observations are valid) or an explicit `height` to choose the first reserve. The reserve includes 16px for a classic horizontal scrollbar. Weekday labels stay visible and attached to the grid while the weeks scroll or the panel resizes. Their grid gap stays small as cells grow; month/year rows and the legend keep fixed text spacing. The weekday rail masks partially visible month names. Month and weekday labels use explicit short Intl formats; full dates use explicit long parts and a shared date pattern. Older engines use the US Sunday and other-locale Monday week-start fallback. Print output scales uniformly to the page. CSS fits the same coordinate space on the server and in the browser; a measured redraw is unnecessary. Plain SVG hosts mount `mountCalendarScroll` from `@k2b/ui/charts`, pass `nav: calendarInspectionNavigation` to `inspectChart`, and dispose both cleanups. Scroll measurements use a calendar-scoped CSSOM rule so fractional widths preserve the server markup; cleanup removes that rule.

Keep loading, empty, error/retry and stale feedback in the host's fixed-height
frame. The newsletter example shows daily opens across a complete year.
## Stacked and 100 % area charts

Use `kind="area" layout="stacked"` for nonnegative parts of a changing total.
Pass ordered `x: (string | number)[]` and
`series: { label: string, data: (number | null)[] }[]`.
Every series must match the length of `x`; negative values and nonfinite
sums are rejected. A missing observation interrupts the stack at that X
position. In normalized mode, a zero total is also a gap, so it never becomes an invented share. Absolute stacks keep a complete zero column as a real zero.

Set `normalize` to show each complete stack as 100 %. The tooltip and typed
data table retain the original amount and its percentage of the total.
The wrapper places complete series names in a bounded, scrollable top legend;
`legend={false}` hides it. Hover, tap and keyboard inspection group the actual
series values at one X position. They do not dim other areas.

`areaLayout(spec, { width, height })` and
`renderAreaSvg({ ...spec, width, height, inspect: true })` from `@k2b/ui/charts`
provide the same calculation and SVG without Solid or a browser.
Portable JSON accepts a named `format`; the component and pure renderer
accept `format(value)`. The component inherits the UI locale, including the
percentage axis and tooltips.
The top legend starts with the final column's amount or share and follows the
inspected column. A missing column (or a zero-sum normalized column) has no inspected values; the
legend uses a dash when its final column is a gap.

Pareto axis endpoints align inward so full formatted values remain visible in small cards. Treemap text uses one name/value block with fixed line spacing; cells without room for both lines leave the text to inspection.

Small Sankey cards start at their source nodes. Labels stay within the scrollable drawing; scroll horizontally to follow later stages.

Waterfall labels and printed amounts follow the drawn container width. Amounts appear when bars are at least 46 CSS pixels wide and the text fits its slot; shrinking to a phone hides them without a hydration redraw.

Deferred drawing hosts can also prepare `waterfallLayout(spec, size)` and pass that geometry to `renderWaterfallLayoutSvg(spec, geometry)`. The prepared and direct renderers produce identical SVG.

Stat-tile trends use the same sparkline SVG and interaction host as `Chart`,
without importing the catalog dispatcher. Adding another chart kind therefore
does not add its renderer to pages that only show stat trends.

### Funnels and ranked lists

Use `kind="funnel"` with `data: [{ label, value }]` for a sequence of counts. Each step shows its value and share of the start; the tooltip also gives its share of the previous step. Values must be nonnegative, and steps may rise above the starting count. A zero or missing denominator shows `–`; missing steps stay gaps. Geometry fits the largest step, so rising counts stay inside the plot.

Use `kind="bar" layout="rows"` for category values, including negative values. If any value is negative, rows retain source order and bars diverge around zero. Ordered categories (`xAxis.ordered`), reference lines, `colorByBar`, explicit `showValues`, axis labels and value-axis domain, scale or ticks also keep the original row drawing. These options preserve the drawing of saved Cloud 0.69 charts.

Unordered nonnegative values without those drawing options use a ranked list. Rows sort descending, with stable order for ties. `share` prints each row's share of the entire input. `limit` shows that many rows and a final “n more · total” summary; the data table retains every source row. `tone="in" | "out"` records flow direction and uses the theme’s incoming or outgoing flow color, falling back to the neutral chart palette. The portable schema rejects `share`, `limit` or `tone` on signed data with “Share, limit and tone need nonnegative values.” Automatic rows in existing data-only bars retain their original layout.

Both descriptions accept `format: NumberFormat` for source values. Percentage calculations keep their own format. The inherited locale formats shares and the remainder label. They use the same category band, keyboard inspection, touch guard and fixed host states as other category charts.

### Nested dot matrix

Use `kind="bar" marks="dots" layout="nested"` for counts inside a shared capacity. Each later series must be a subset of the previous series: clicks are part of opens, so both measure from zero. Counts must be nonnegative and no larger than `total`.

Each category is two dots wide. The smallest nested subset uses the strongest color, the larger set's remainder is lighter, and unused capacity is grey. `total` defaults to the largest observed count (at least one); `dots` defaults to 100 and must be an even positive integer. Values round to the nearest dot; tooltips, live legend values and the data table retain the exact counts. Every dot counts toward the host's mark budget before rendering.

A missing nested observation leaves the category drawing as a gap. Zero counts retain a fully grey matrix. The full category is one hover, keyboard and tap target, and the tooltip stays at the top of the plot when moving between its dots. Comparisons, logarithmic scales and normalization are unavailable for nested matrices.

The DOM-free `nestedDotOptions` helper from `@k2b/ui/charts/core` shares these checks with the portable schema and returns the resolved capacity and dot count. Direct calls throw on invalid options; schema hosts can pass an issue callback as the second argument to collect validation errors.

Percentage bar and dot-matrix descriptions show the latest category in their legend until inspection shows the category at the cursor. They never sum percentages across periods. For direct `Chart.Bar` calls with a custom percentage formatter, set `legendValues="latest"`; count series keep summed totals by default.

## Balance flows across periods

`Chart.BalanceFlow` and `kind="balanceFlow"` explain a settlement balance in one
currency. Supply `currency` and ordered `periods`, each with `label`, `opening`,
`inflows: {label,value}[]`, `outflows: {label,value}[]`, and `closing`.
The JSON entry rejects a period unless opening + inflows − outflows = closing,
and rejects a boundary unless its closing equals the next opening. Decimal input
values are compared exactly; the chart never rounds an inconsistent ledger into
balance. Flows are nonnegative; a negative balance is labelled **owed**.

Opening and closing share blue. Receipts use the turquoise money-in tokens,
deductions the violet money-out tokens, with direction arrows and unsigned
currency values. The available node stays neutral. Red and green have no role.
Every desktop bar keeps a caption; closely spaced flows use staggered captions with leaders.
Long labels keep their full text in the tooltip and table. Narrow panels show the
complete name and amount rows below the drawing, with wrapping names and tabular
numbers; they do not squeeze or cut labels inside the bands.

All periods share one horizontally scrollable canvas and one amount scale. Opening
and closing stay at the bottom; the blue closing band continues directly into the
next opening with identical thickness. The boundary has one balance caption and
one shared node in normal width; other inflow/outflow nodes sit inside their month with a clear
gap. The shared tooltip names the closing and following opening together;
accessible names replace native browser tooltips. Month names stay above their part of the flow. The newest period is visible in the server frame, before any script runs.
Touch or trackpad scrolls through earlier months with snap points at boundaries.
On phones, adjacent months peek beside the current month. Compact amount rows
with hairline separators sit directly below the drawing; names wrap beside
right-aligned tabular amounts. The list shows up to six rows, using the shortest
period to set a shared viewport height. Longer lists scroll inside it. Scroll
edges fade softly.
Previous/Next or Left/Right scroll one period, timed by `--k2b-motion-base`;
either the operating system preference or `html[data-k2b-motion="reduced"]`
removes animated scrolling. Up/Down inspect amounts, Enter pins and Escape
dismisses. The buttons disable at the ends. Accessible summaries cover every
period's opening, total inflows, total outflows and closing. Diagram/Table
switches between the continuous flow and complete tables for all periods.

The drawing uses the largest period to keep a common scale. On phones, the frame
uses the compact list viewport and crops the unused SVG caption space.
`state` is a Solid-only prop: `loading`, `empty`, `error`, `stale` or `data`.
`onRetry` handles retry; `error` can supply a load-failure explanation. Invalid
accounting names the offending period in the frame and Notebook diagnostic. A stale
notice occupies the subtitle line. Changing period, view, hover or state keeps the
frame height. `view`/`onViewChange` optionally control the Diagram/Table switch.
The JSON form carries the data, currency and optional validated
BCP 47 `locale`; it uses the inherited UI locale by default. Assistant frames load
paint and interaction from separate cached offline assets when this kind is first
drawn. Other app frames retain only validation, initial sizing and lazy loading.
Hosts with an existing inspector can call `mountBalanceFlowController(root, options,
inspectChart)` from `@k2b/ui/charts`; `mountBalanceFlow` supplies that dependency
for ordinary hosts. Initial mounting keeps the full server frame intact; the
shared tooltip mounts when a person first interacts with the drawing.
`chartNumberFormatters` in `@k2b/ui/charts/core` also serves
the portable table adapter, preserving one number-formatting contract.

In Notebook chart directives, use `type: balanceFlow`, `currency: EUR` and
`periods: [...]` with the period array as one line of JSON. The note reserves the
same frame while loading and prints every period's complete value table.
