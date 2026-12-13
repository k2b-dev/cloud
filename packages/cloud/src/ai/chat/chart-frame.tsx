import {
  ChartExplorer,
  type ChartExplorerColumn,
  type ChartLegendEntry,
  type ChartSnapshot,
  type createChartCursor,
  SegmentedControl,
  useLocale,
} from "@k2b/ui";
import { chartSvgWithUiPalette } from "@k2b/ui/charts/core";
import { createMemo, createSignal, createUniqueId, type JSX, Show } from "solid-js";
import { BlockActions, useBlockFrame, useBlockIsLarge } from "../../blocks/block-actions";
import { blockFileName, chartImage, saveBlob } from "../../blocks/block-copy";
import { blockWords } from "../../blocks/messages";
import {
  type CloudAiChartRow,
  type CloudAiChartTable,
  chartDateTime,
  cloudAiChartXValueFormat,
  cloudAiNumberFormatters,
} from "../chart-block";
import type { CloudAiChartInput } from "../default-tool-contracts";
import { aiChatMessages } from "./messages";

type Kind = CloudAiChartInput["kind"];
export type DrawnChart = { input: CloudAiChartInput; table: CloudAiChartTable; snapshot: ChartSnapshot; legend: ChartLegendEntry[] };
/**
 * Single values and trends need less room than a plot with axes. Bar gauges hold at most eight 28-unit rows of the
 * 280-unit drawing; at 12rem a row is still taller than its text.
 */
export const chartHeight = (kind: Kind) =>
  kind === "sparkline" ? "8rem" : kind === "stat" ? "10rem" : kind === "barGauge" ? "12rem" : "18rem";
/** A drawing taller than the usual 280 units, such as many bar rows, grows its frame up to 40rem and scrolls inside. */
const grownHeight = (kind: Kind, chart: DrawnChart | null) =>
  chart && chart.snapshot.height > 280 ? `min(40rem, max(${chartHeight(kind)}, ${chart.snapshot.height}px))` : chartHeight(kind);

// A change is meaningful only along one chronological series. Never turn a row index into a calendar date,
// crop a forecast or annotation, or imply that a rise is good. Keep the original data for All.
function datedLine(input: CloudAiChartInput | undefined) {
  if (
    input?.kind !== "line" ||
    input.series.length !== 1 ||
    input.forecast ||
    input.marker ||
    input.xAxis?.domain ||
    input.references?.some((ref) => ref.axis === "x")
  )
    return;
  const series = input.series[0]!;
  if (series.role || series.data.length < 2) return;
  const times = series.data.map(({ x }) => (typeof x === "string" ? (chartDateTime(x) ?? Number.NaN) : Number.NaN));
  if (times.some((time, i) => !Number.isFinite(time) || !Number.isFinite(series.data[i]!.y) || (i > 0 && time <= times[i - 1]!))) return;
  const start = times.findIndex((time) => time >= times.at(-1)! - 15 * 86_400_000);
  return { input, series, times, start: start > 0 && start < times.length - 1 ? start : 0 };
}

export function ChartFrame(props: {
  title: string;
  subtitle?: string;
  kind: Kind;
  chart: DrawnChart | null;
  empty?: JSX.Element;
  cursor?: ReturnType<typeof createChartCursor>;
  /** A chart of a titled group: its title sits one heading level and one size below the group's. */
  nested?: boolean;
  /**
   * The frame takes the drawing's height (`grownHeight`). Only for a drawing present with the first frame: a frame
   * that waits for its data keeps the kind's height, so the data never moves the chat.
   */
  grow?: boolean;
  /** The first-use tool placeholder reserves the same renderer-derived height. */
  height?: number;
  /** A bound, single chart has its data even while drawing code is loading. */
  input?: CloudAiChartInput;
  redraw?: (input: CloudAiChartInput, locale: string) => DrawnChart | null;
}) {
  const locale = useLocale();
  // In a chat answer the frame owns the head's controls: Copy as a picture and Maximize, no view switcher.
  const frame = useBlockFrame();
  const large = useBlockIsLarge();
  const words = () => aiChatMessages(locale());
  const caption = createUniqueId();
  const line = createMemo(() => (frame || large ? datedLine(props.input) : undefined));
  const [period, setPeriod] = createSignal<"all" | "recent">("all");
  const recent = createMemo(() => {
    const data = line();
    if (!data?.start || period() !== "recent") return;
    return props.redraw?.({ ...data.input, series: [{ ...data.series, data: data.series.data.slice(data.start) }] }, locale());
  });
  const chart = () => recent() ?? props.chart;
  const summary = createMemo(() => {
    const data = line();
    if (!data) return;
    const points = data.series.data;
    const start = recent() ? data.start : 0;
    const last = points.at(-1)!.y;
    const delta = last - points[start]!.y;
    const format = data.input.tooltip?.format ?? data.input.yAxis?.format;
    if ((format && "date" in format) || !Number.isFinite(delta)) return;
    const number = cloudAiNumberFormatters(
      format,
      locale(),
      points.map((p) => p.y),
    ).value;
    const change =
      format?.style === "percent"
        ? new Intl.NumberFormat(locale(), { maximumFractionDigits: 3 }).format(delta * 100) + " " + blockWords(locale()).points
        : number(delta);
    const first = data.times[start]!;
    const date =
      String(points[start]!.x).length === 10 && new Date(first).getUTCFullYear() === new Date(data.times.at(-1)!).getUTCFullYear()
        ? new Intl.DateTimeFormat(locale(), { timeZone: "UTC", month: "short", day: "numeric" }).format(first)
        : cloudAiChartXValueFormat(data.input, locale())(first);
    return { value: number(last), change: words().chartChange({ change: delta > 0 ? "+" + change : change, date }) };
  });
  const picture = () => {
    const drawn = chart()?.snapshot;
    if (!drawn?.svg) throw new Error("No drawing");
    return chartImage(chartSvgWithUiPalette(drawn.svg), { width: drawn.width, height: drawn.height });
  };
  const columns = () =>
    chart()
      ? chart()!.table.columns.map(
          (column): ChartExplorerColumn<CloudAiChartRow> => ({
            id: column.id,
            label: column.label,
            value: (row) => row.cells[column.id] ?? "",
            sortValue: (row) => row.values[column.id] ?? null,
            align: column.numeric ? "right" : "left",
          }),
        )
      : // A frame without a drawing keeps the explorer's header and height; its one column is never shown.
        [{ id: "value", label: aiChatMessages(locale()).chartUnavailable, value: () => "" }];
  return (
    <>
      <ChartExplorer
        title={props.title}
        headingLevel={props.nested ? 4 : 3}
        description={summary() ? undefined : props.subtitle}
        controls={
          <Show when={summary()}>
            {(value) => (
              <div class="cloud-chart-summary">
                <output aria-describedby={props.subtitle ? caption : undefined}>
                  <strong>{value().value}</strong>
                  <span>{value().change}</span>
                </output>
                <Show when={!large && line()?.start}>
                  <SegmentedControl<"all" | "recent">
                    size="sm"
                    ariaLabel={words().chartPeriod}
                    options={[
                      { value: "all", label: words().chartAll },
                      { value: "recent", label: words().chartRecent },
                    ]}
                    value={period}
                    disabled={!props.redraw}
                    onValueChange={setPeriod}
                  />
                </Show>
              </div>
            )}
          </Show>
        }
        height={
          summary() && !large
            ? "clamp(11rem, 42cqi, 18rem)"
            : props.height !== undefined && props.height > 280
              ? `min(40rem, max(${chartHeight(props.kind)}, ${props.height}px))`
              : props.grow
                ? grownHeight(props.kind, props.chart)
                : chartHeight(props.kind)
        }
        data={chart() ? { chart: chart()!.snapshot, rows: chart()!.table.rows } : { chart: emptySnapshot(props.kind), rows: [] }}
        columns={columns()}
        legend={props.chart?.legend.length ? props.chart.legend : undefined}
        cursor={props.cursor}
        empty={props.empty}
        renderDetails={false}
        class={props.nested ? "[&_h4]:text-sm!" : undefined}
        // In an answer the head carries Copy and Maximize only (Feinschliff v3 §5). Drawn large, the chart gets the
        // explorer's own controls back, so its rows stay one switch away as a table; the Lightbox copies the picture.
        headerControls={frame && !large ? "owner" : "explorer"}
        actions={
          frame && !large ? (
            <BlockActions
              kind="chart"
              name={props.title}
              copy={() => ({ image: picture })}
              download={async () => saveBlob(await picture(), blockFileName(props.title, "png"))}
              content={() => (
                <ChartFrame
                  {...props}
                  chart={chart()}
                  input={summary() ? chart()?.input : undefined}
                  title={recent() ? `${props.title} · ${words().chartRecent}` : props.title}
                />
              )}
            />
          ) : undefined
        }
      />
      <Show when={summary() && props.subtitle}>
        <p id={caption} class="cloud-chart-caption">
          {props.subtitle}
        </p>
      </Show>
    </>
  );
}

const emptySnapshot = (kind: Kind): ChartSnapshot => ({
  kind,
  svg: "",
  width: 480,
  height: 280,
  stretch: true,
  marks: [],
});

export type GroupSummary = {
  title: string;
  subtitle?: string;
  linkX: boolean;
  layout: "stack" | "grid";
  charts: { kind: Kind; title: string; subtitle?: string }[];
};
