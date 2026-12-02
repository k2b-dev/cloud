import { type ChartInput, chartDateTime, chartNumberFormatters, chartSteppingIssue } from "@k2b/editor/charts";
import { computeDomain, extendDomainToNice, niceStep } from "@k2b/ui/charts/core";
import { chartDataIssue } from "../ai/chart-block";

/**
 * An explorer: one dataset, several charts of it and the table of the rows shown, with a filter, a step through the
 * data and a comparison of two steps. Gustav's explorer views and the `Explorer` block share this logic: the checks a
 * shape cannot state, the controls in the reader's language, and the projection of the chosen rows into every chart.
 * Pure and free of components, so a server, a terminal and the browser read one result.
 */

/** Gustav's measured chart renderer: 8 series of 480 values each, 3,840 marks in all (`CLOUD_AI_CHART_MAX_*`). */
export const EXPLORER_LIMITS = Object.freeze({ series: 8, values: 480, marks: 8 * 480, views: 6 });

export type ExplorerReference = { type: string; id: string; title?: string };
export type ExplorerCell = string | number | null | ExplorerReference;
export type ExplorerRow = Readonly<Record<string, ExplorerCell>>;
export type ExplorerColumn = {
  id: string;
  label?: string;
  type: "text" | "number" | "date" | "datetime" | "ref";
  format?: Parameters<typeof chartNumberFormatters>[0];
};
type ExplorerAxes = { id: string; label: string; x: string };
export type ExplorerChart =
  | (ExplorerAxes & { kind: "bar"; y: string })
  | (ExplorerAxes & { kind: "line" | "scatter"; y: string | readonly string[]; series?: string })
  | (ExplorerAxes & { kind: "heatmap"; y: string; value: string });
export type ExplorerData = {
  columns: readonly ExplorerColumn[];
  rows: readonly ExplorerRow[];
  views: readonly ExplorerChart[];
  controls?: { filter?: string; step?: string; compare?: boolean };
};
/** Where a check reports: a Zod refinement context, or a list a caller collects. */
export type IssueSink = {
  addIssue: (issue: { code: "custom"; path: (string | number)[]; message: string }) => void;
  readonly issues: readonly unknown[];
};

/**
 * A reference without its title stands as this neutral word, never as its bare id: Cloud names references for the
 * reading person when the chat reads the view, so a reference left untitled is one this person may not read or one
 * that is gone. It opens nothing.
 */
export const cloudAiReferenceUnavailable = (locale: string) =>
  locale.toLowerCase().startsWith("de") ? "Nicht verfügbar" : "Not available";
export const referenceTitle = (ref: { title?: string }, locale: string) => ref.title?.trim() || cloudAiReferenceUnavailable(locale);

export const viewCellIssue = (type: ExplorerColumn["type"], cell: ExplorerCell): string | undefined => {
  if (cell === null) return undefined;
  if (type === "number") return typeof cell === "number" ? undefined : "Expected a number or null.";
  // Text columns have always shown numbers as written, such as ids mixed with names.
  if (type === "text") return typeof cell !== "object" ? undefined : "Expected text, a number or null.";
  if (type === "ref") return typeof cell === "object" ? undefined : "Expected a Cloud reference or null.";
  const pattern = type === "date" ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
  if (typeof cell !== "string" || !pattern.test(cell) || chartDateTime(cell) === undefined)
    return type === "date" ? "Expected a valid YYYY-MM-DD date or null." : "Expected a valid wall-clock datetime or null.";
  return undefined;
};

export const checkViewTableData = (
  value: { columns: readonly ExplorerColumn[]; rows: readonly ExplorerRow[]; footer?: ExplorerRow },
  ctx: IssueSink,
) => {
  const columns = new Map(value.columns.map((column) => [column.id, column]));
  value.columns.forEach((column, index) => {
    if (value.columns.findIndex((entry) => entry.id === column.id) !== index)
      ctx.addIssue({ code: "custom", path: ["columns", index, "id"], message: "Column ids must be unique." });
    if (column.format && column.type !== "number")
      ctx.addIssue({ code: "custom", path: ["columns", index, "format"], message: "Only number columns may have a format." });
  });
  const checkRow = (cells: ExplorerRow, path: (string | number)[]) => {
    for (const [id, cell] of Object.entries(cells)) {
      const column = columns.get(id);
      const message = column ? viewCellIssue(column.type, cell) : "Unknown column id.";
      if (message) ctx.addIssue({ code: "custom", path: [...path, id], message });
    }
  };
  value.rows.forEach((cells, index) => checkRow(cells, ["rows", index]));
  if (value.footer) checkRow(value.footer, ["footer"]);
  return columns;
};

/** Every rule of an explorer that its shape alone cannot say: column references, distinct values, marks and axes. */
export function checkExplorer(value: ExplorerData, ctx: IssueSink): void {
  const columns = checkViewTableData(value, ctx);
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  const reference = (id: string, path: (string | number)[], types?: readonly string[]) => {
    const column = columns.get(id);
    if (!column) issue(path, "Unknown column id; choose an id from columns.");
    // A reference opens an object; it has no value to plot, group or step by.
    else if (column.type === "ref") issue(path, "Reference columns show only in the table; choose a text, number or date column.");
    else if (types && !types.includes(column.type)) issue(path, `Choose a ${types.join(", ")} column.`);
  };
  const nonNull = (id: string, path: (string | number)[], max: number) => {
    reference(id, path);
    const cells = value.rows.map((row) => cloudAiViewScalarCellOf(row, id));
    if (cells.some((cell) => cell == null)) issue(path, "Every row needs a non-null cell in this column; fill missing cells first.");
    if (new Set(cells).size > max) issue(path, `Use at most ${max} distinct values in this column; aggregate or split the dataset.`);
  };
  if (value.controls?.filter !== undefined) nonNull(value.controls.filter, ["controls", "filter"], EXPLORER_LIMITS.series);
  if (value.controls?.step !== undefined) nonNull(value.controls.step, ["controls", "step"], EXPLORER_LIMITS.values);
  if (value.controls?.compare && value.controls.step === undefined)
    issue(["controls", "compare"], "Comparison needs controls.step; choose a step column.");
  value.views.forEach((chart, index) => {
    const path = ["views", index];
    if (value.views.findIndex((entry) => entry.id === chart.id) !== index)
      issue([...path, "id"], "View ids must be unique; choose a different id.");
    const point = chart.kind === "line" || chart.kind === "scatter";
    reference(chart.x, [...path, "x"], point ? ["number", "date", "datetime"] : undefined);
    const ys = Array.isArray(chart.y) ? chart.y : [chart.y];
    ys.forEach((id, i) => {
      const yPath = [...path, "y", ...(Array.isArray(chart.y) ? [i] : [])];
      reference(id, yPath, chart.kind === "heatmap" ? undefined : ["number"]);
      if (ys.indexOf(id) !== i) issue(yPath, "Y columns must be unique; remove the repeated column.");
    });
    if (chart.kind === "heatmap") reference(chart.value, [...path, "value"], ["number"]);
    if (point && chart.series !== undefined) {
      if (Array.isArray(chart.y)) issue([...path, "series"], "Series needs a single y column; use y as a column id.");
      nonNull(chart.series, [...path, "series"], EXPLORER_LIMITS.series);
    }
    if (value.controls?.compare && !point) issue(path, "Comparison needs line or scatter views; change the kind or disable compare.");
    if (value.rows.length * ys.length > EXPLORER_LIMITS.marks)
      issue(
        path,
        `The view has ${value.rows.length * ys.length} marks; the limit is ${EXPLORER_LIMITS.marks}. Aggregate or split into several views.`,
      );
  });
  // Projection assumes typed cells and known columns; report those errors before computing axes.
  if (ctx.issues.length) return;
  const format = cloudAiViewCellFormatter(value.columns, "en");
  value.views.forEach((chart, index) => {
    if (chart.kind !== "bar" && chart.kind !== "heatmap") return;
    const seen = new Map<string | number | null, Set<string>>();
    for (const row of value.rows) {
      if (cloudAiViewScalarCellOf(row, chart.kind === "bar" ? chart.y : chart.value) == null) continue;
      const step = value.controls?.step === undefined ? null : cloudAiViewScalarCellOf(row, value.controls.step);
      const labels = chart.kind === "bar" ? [format(chart.x, row)] : [format(chart.x, row), format(chart.y, row)];
      const key = JSON.stringify(labels);
      const keys = seen.get(step) ?? new Set<string>();
      if (keys.has(key)) {
        issue(
          ["views", index],
          chart.kind === "bar"
            ? "Use one row per displayed x label in each step; aggregate rows first."
            : "Use one row per displayed x/y label pair in each step; aggregate rows first.",
        );
        break;
      }
      keys.add(key);
      seen.set(step, keys);
    }
  });
  if (ctx.issues.length) return;
  value.views.forEach((chart, index) => {
    if (chart.kind === "heatmap") return;
    const ys = Array.isArray(chart.y) ? chart.y : [chart.y];
    const counts = new Map<string | number | null, Map<string | number | null, number>>();
    let largest = 0;
    for (const row of value.rows) {
      if (chart.kind !== "bar" && cloudAiViewScalarCellOf(row, chart.x) == null) continue;
      const step = value.controls?.step === undefined ? null : cloudAiViewScalarCellOf(row, value.controls.step);
      for (const id of ys) {
        if (typeof cloudAiViewScalarCellOf(row, id) !== "number") continue;
        const series = chart.kind !== "bar" && chart.series !== undefined ? cloudAiViewScalarCellOf(row, chart.series) : id;
        let state = counts.get(step);
        if (!state) {
          state = new Map();
          counts.set(step, state);
        }
        const count = (state.get(series) ?? 0) + 1;
        state.set(series, count);
        largest = Math.max(largest, count);
      }
    }
    if (largest > EXPLORER_LIMITS.values)
      issue(
        ["views", index],
        `The view draws ${largest} ${chart.kind === "bar" ? "bars" : "points in one series"} ${value.controls?.step === undefined ? "in total" : "in one step"}; the limit is ${EXPLORER_LIMITS.values}. Aggregate the rows, keep the top ones, or add a step column.`,
      );
  });
  if (ctx.issues.length) return;
  const whole = cloudAiExplorerState(value, {}, "en");
  // Date axes vary by step. Group once; checking their points needs neither legends nor dataset-wide domains again.
  const stepRows = new Map<string | number | null, ExplorerRow[]>();
  if (value.controls?.step !== undefined)
    for (const row of value.rows) {
      const key = cloudAiViewScalarCellOf(row, value.controls.step);
      const rows = stepRows.get(key);
      if (rows) rows.push(row);
      else stepRows.set(key, [row]);
    }
  value.views.forEach((chart, index) => {
    const input = whole.charts[chart.id]!.input;
    // Check the whole fixed domain, including values whose other coordinate is null.
    let raw: ChartInput = input;
    if (input.kind === "bar")
      raw = { ...input, data: [...input.data, ...(input.yAxis?.domain ?? []).map((value) => ({ label: "", value }))], yAxis: undefined };
    if (input.kind === "line" || input.kind === "scatter") {
      const points = input.series.flatMap((series) => series.data);
      const xDomain = input.xAxis?.domain;
      const yDomain = input.yAxis?.domain;
      raw = {
        ...input,
        xAxis: undefined,
        yAxis: undefined,
        series: [
          {
            data: [
              ...points,
              ...(yDomain ?? []).map((y) => ({ x: points[0]?.x ?? xDomain?.[0] ?? 0, y })),
              ...(xDomain ?? []).map((x) => ({ x, y: yDomain?.[0] ?? 0 })),
            ],
          },
        ],
      };
    }
    const domains = [
      ...("xAxis" in input && input.kind !== "bar" && input.xAxis?.domain ? [input.xAxis.domain] : []),
      ...("yAxis" in input && input.yAxis?.domain ? [input.yAxis.domain] : []),
    ];
    const stepping = domains.some(
      ([min, max]) =>
        min === undefined ||
        max === undefined ||
        !Number.isFinite(min) ||
        !Number.isFinite(max) ||
        min >= max ||
        !Number.isFinite(max - min),
    )
      ? "The values cannot form a finite axis; rescale them first."
      : chartSteppingIssue(raw);
    if (stepping) issue(["views", index], stepping);
    if (chart.kind === "heatmap" && input.kind === "heatmap") {
      const pairs = new Map(
        value.rows.map((row) => {
          const cell = { x: format(chart.x, row), y: format(chart.y, row), value: 0 };
          return [JSON.stringify([cell.x, cell.y]), cell];
        }),
      );
      const fit = chartDataIssue({ kind: "heatmap", title: chart.label, data: [...pairs.values()] });
      if (fit) issue(["views", index], fit);
    }
    if (
      (input.kind === "line" || input.kind === "scatter") &&
      columns.get(chart.x)!.type !== "number" &&
      value.controls?.step !== undefined
    ) {
      const ys = Array.isArray(chart.y) ? chart.y : [chart.y];
      stepRows.forEach((rows) => {
        const data: { x: string; y: number }[] = [];
        for (const row of rows) {
          const x = cloudAiViewScalarCellOf(row, chart.x);
          if (typeof x !== "string") continue;
          for (const id of ys) {
            const y = cloudAiViewScalarCellOf(row, id);
            if (typeof y === "number") data.push({ x, y });
          }
        }
        const error = chartSteppingIssue({ ...input, series: [{ data }] });
        if (error) issue(["views", index], error);
      });
    }
  });
}

export const viewDateFormatter = (locale: string) => {
  let dateFormat: Intl.DateTimeFormat | undefined;
  let shortTimeFormat: Intl.DateTimeFormat | undefined;
  let mediumTimeFormat: Intl.DateTimeFormat | undefined;
  return (type: "date" | "datetime", cell: string): string => {
    const options = { timeZone: "UTC", dateStyle: "medium" } as const;
    if (type === "date") {
      dateFormat ??= new Intl.DateTimeFormat(locale, options);
      return dateFormat.format(chartDateTime(cell));
    }
    if (cell.length > 16) {
      mediumTimeFormat ??= new Intl.DateTimeFormat(locale, { ...options, timeStyle: "medium" });
      return mediumTimeFormat.format(chartDateTime(cell));
    }
    shortTimeFormat ??= new Intl.DateTimeFormat(locale, { ...options, timeStyle: "short" });
    return shortTimeFormat.format(chartDateTime(cell));
  };
};

// Column ids are data; missing cells must not read Object.prototype.
export const cloudAiViewCellOf = (cells: ExplorerRow, id: string) => (Object.hasOwn(cells, id) ? cells[id]! : null);

/** Explorer encodings reject ref columns before projection; reference cells have no scalar value. */
export const cloudAiViewScalarCellOf = (cells: ExplorerRow, id: string): string | number | null => {
  const cell = cloudAiViewCellOf(cells, id);
  return typeof cell === "object" ? null : cell;
};

export function cloudAiViewCellFormatter(columns: readonly ExplorerColumn[], locale: string) {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const numberFormats = new Map(
    columns
      .filter((column) => column.type === "number")
      .map((column) => {
        return [column.id, chartNumberFormatters(column.format, locale).value] as const;
      }),
  );
  const date = viewDateFormatter(locale);
  const formatCell = (column: ExplorerColumn, cell: Exclude<ExplorerRow[string], null>): string => {
    if (typeof cell === "object") return referenceTitle(cell, locale);
    if (column.type === "number" && typeof cell === "number") return numberFormats.get(column.id)!(cell);
    if ((column.type === "date" || column.type === "datetime") && typeof cell === "string") return date(column.type, cell);
    return String(cell);
  };
  return (id: string, cells: ExplorerRow): string => {
    const cell = cloudAiViewCellOf(cells, id);
    return cell == null ? "" : formatCell(byId.get(id)!, cell);
  };
}

export type CloudAiExplorerRequest = { step?: string; visibleKeys?: readonly string[]; referenceStep?: string };
type Cell = string | number | null;
const distinct = (view: ExplorerData, id: string) => [...new Set(view.rows.map((row) => cloudAiViewScalarCellOf(row, id)))];

/** Localized step and filter choices in dataset order, initially showing the last step. */
export function cloudAiExplorerControls(view: ExplorerData, locale: string) {
  const format = cloudAiViewCellFormatter(view.columns, locale);
  const entries = (id: string | undefined) =>
    id === undefined ? [] : distinct(view, id).map((cell, position) => ({ key: String(position), label: format(id, { [id]: cell }) }));
  const steps = entries(view.controls?.step);
  const series = entries(view.controls?.filter).map((entry, color) => ({ ...entry, color }));
  const initial: CloudAiExplorerRequest = steps.length ? { step: steps.at(-1)!.key } : {};
  return { steps, series, initial };
}

type ExplorerChartState = {
  input: ChartInput;
  marks: number[][];
  legend: { label: string; color: number; seriesIndex: number; style?: "solid" | "dashed"; reference?: boolean }[];
};

/** Project current and reference rows into every view, retaining dataset-wide axes and series palette slots. */
export function cloudAiExplorerState(
  view: ExplorerData,
  request: CloudAiExplorerRequest,
  locale: string,
): {
  rows: number[];
  charts: Record<string, ExplorerChartState>;
} {
  const format = cloudAiViewCellFormatter(view.columns, locale);
  const columns = new Map(view.columns.map((column) => [column.id, column]));
  const stepId = view.controls?.step;
  const filterId = view.controls?.filter;
  const steps = stepId === undefined ? [] : distinct(view, stepId);
  const filters = filterId === undefined ? [] : distinct(view, filterId);
  const stepValue = (key: string | undefined): Cell | undefined =>
    key === undefined ? undefined : steps.find((_, index) => String(index) === key);
  const current = stepValue(request.step);
  const reference = stepValue(request.referenceStep);
  // A reference on the shown step would only draw every point twice; it compares once the slider moves.
  const comparing = stepId !== undefined && reference !== undefined && request.referenceStep !== request.step;
  const visible = filterId === undefined || request.visibleKeys === undefined ? undefined : new Set(request.visibleKeys);
  const included = (index: number) =>
    !visible || visible.has(String(filters.indexOf(cloudAiViewScalarCellOf(view.rows[index]!, filterId!))));
  const currentRows = view.rows.flatMap((row, index) =>
    included(index) && (stepId === undefined || request.step === undefined || cloudAiViewScalarCellOf(row, stepId) === current)
      ? [index]
      : [],
  );
  const referenceRows = comparing
    ? view.rows.flatMap((row, index) => (included(index) && cloudAiViewScalarCellOf(row, stepId!) === reference ? [index] : []))
    : [];
  const shown = new Set([...currentRows, ...referenceRows]);
  const rows = view.rows.flatMap((_, index) => (shown.has(index) ? [index] : []));
  const numbers = (ids: string[]) =>
    view.rows.flatMap((row) =>
      ids.flatMap((id) => {
        const cell = cloudAiViewScalarCellOf(row, id);
        return typeof cell === "number" ? [cell] : [];
      }),
    );
  const domain = (values: number[], zero = false): [number, number] => {
    const [min, max] = computeDomain(zero ? [...values, 0] : values);
    const step = niceStep(max - min, 5);
    const ends = [Math.floor(min / step) * step, Math.ceil(max / step) * step];
    // Invalid input is inspected before rejection too; never enter the stdlib tick loop for unsafe ranges.
    if (!Number.isFinite(step) || step <= 0 || ends.some((end) => !Number.isFinite(end) || end + step === end || end - step === end))
      return [min, max];
    return extendDomainToNice(min, max, step).domain;
  };
  // A number x axis spans exactly the data, so months 1..12 do not start at a padded 0; value axes round to nice ends.
  const axis = (ids: string[], options: { zero?: boolean; exact?: boolean } = {}) => {
    const column = columns.get(ids[0]!)!;
    const values = column.type === "number" ? numbers(ids) : [];
    const [min, max] = values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
    return {
      ...(ids.length === 1 ? { label: column.label ?? column.id } : {}),
      ...(column.format ? { format: column.format } : {}),
      ...(column.type === "number" ? { domain: options.exact && min < max ? [min, max] : domain(values, options.zero) } : {}),
    };
  };
  const charts = view.views.map((chart): [string, ExplorerChartState] => {
    const title = chart.label;
    if (chart.kind === "bar") {
      const marks: number[][] = [[]];
      const data = rows.flatMap((index) => {
        const row = view.rows[index]!;
        const value = cloudAiViewScalarCellOf(row, chart.y);
        if (typeof value !== "number") return [];
        marks[0]!.push(index);
        return [{ label: format(chart.x, row), value }];
      });
      return [chart.id, { input: { kind: "bar", title, data, yAxis: axis([chart.y], { zero: true }) }, marks, legend: [] }];
    }
    if (chart.kind === "heatmap") {
      const marks: number[][] = [[]];
      const data = rows.flatMap((index) => {
        const row = view.rows[index]!;
        const value = cloudAiViewScalarCellOf(row, chart.value);
        if (typeof value !== "number") return [];
        marks[0]!.push(index);
        return [{ x: format(chart.x, row), y: format(chart.y, row), value }];
      });
      const [min, max] = computeDomain(numbers([chart.value]));
      return [chart.id, { input: { kind: "heatmap", title, data, min, max, format: columns.get(chart.value)!.format }, marks, legend: [] }];
    }
    const ys = Array.isArray(chart.y) ? chart.y : [chart.y];
    const groups = chart.series === undefined ? undefined : distinct(view, chart.series);
    const names = groups
      ? groups.map((cell) => format(chart.series!, { [chart.series!]: cell }))
      : ys.map((id) => columns.get(id)!.label ?? id);
    const series: { label: string; data: { x: string | number; y: number }[]; role?: "reference" }[] = [];
    const marks: number[][] = [];
    const legend: ExplorerChartState["legend"] = [];
    const stepLabel = (cell: Cell | undefined) => (stepId === undefined || cell === undefined ? "" : format(stepId, { [stepId]: cell }));
    const add = (indexes: number[], offset: number, reference = false) => {
      while (series.length < offset + names.length) {
        series.push({ label: "", data: [] });
        marks.push([]);
      }
      names.forEach((name, slot) => {
        series[offset + slot] = {
          label: comparing ? `${name} · ${stepLabel(reference ? stepValue(request.referenceStep) : current)}` : name,
          data: [],
          ...(reference ? { role: "reference" } : {}),
        };
      });
      for (const index of indexes) {
        const row = view.rows[index]!;
        ys.forEach((id, yIndex) => {
          const x = cloudAiViewScalarCellOf(row, chart.x);
          const y = cloudAiViewScalarCellOf(row, id);
          if (x == null || typeof y !== "number") return;
          const slot = offset + (groups ? groups.indexOf(cloudAiViewScalarCellOf(row, chart.series!)) : yIndex);
          series[slot]!.data.push({ x, y });
          marks[slot]!.push(index);
        });
      }
      names.forEach((_, slot) => {
        const entry = series[offset + slot]!;
        if (entry.data.length)
          legend.push({
            label: entry.label,
            color: slot % 8,
            seriesIndex: offset + slot,
            ...(chart.kind === "line" ? { style: reference ? "dashed" : "solid" } : {}),
            ...(reference ? { reference: true } : {}),
          });
      });
    };
    add(currentRows, 0);
    if (comparing) add(referenceRows, 8, true);
    return [
      chart.id,
      { input: { kind: chart.kind, title, series, xAxis: axis([chart.x], { exact: true }), yAxis: axis(ys) }, marks, legend },
    ];
  });
  return { rows, charts: Object.fromEntries(charts) };
}
