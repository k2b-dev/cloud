import { highlight, text } from "@k2b/stdlib";
import { markdownTokenizer, prepareChartSnapshot } from "@k2b/ui";
import { barChartLayout, calendarLayout, calendarViewportHeight, hbarLayout } from "@k2b/ui/charts";
import { balanceFlowHeight, chartSvgWithUiPalette, paretoLayout, renderBalanceFlowHtml, sankeyFrame } from "@k2b/ui/charts/core";
import { Lexer, type Tokens } from "marked";
import type { z } from "zod";
import {
  type ChartInput,
  type ChartNumberFormat,
  type ChartTable,
  chartLegend,
  chartMarkKey,
  chartReferenceMark,
  chartRenderOptions,
  chartRows,
  chartTable,
  chartTooltip,
} from "../../charts";
import { type EvalResult, evaluateTableCell, isFormula, isTotalRow } from "../../formula";
import { chartBlockMessages } from "../chart-block-messages";
import { evaluatePrettyTable, type PrettyTableOptions } from "../pretty-table";
import { extractNamedBlocks, isNamedBlockHandle, type NamedDataEntry, namedBlockBody, parseNamedDataBlockResult } from "./named-blocks";
import { directives, type NotebookBlockDiagnostic, type NotebookBlockDiagnosticCode, parseScalar, parseValue } from "./query-blocks";

/** `locale`, `renderInline` and `textOf` are those of the tables beside the charts: a text that a formula builds with `&` or
 *  JOIN is then the same in the table and in the chart. */
export type MarkdownChartOptions = Pick<PrettyTableOptions, "locale" | "renderInline" | "textOf"> & {
  maxBlocks: number;
  maxSeries: number;
  maxValues: number;
  /** The host supplies any input policy beyond portable chart parsing. */
  schema: z.ZodType<ChartInput>;
  drawingIssue?: (input: ChartInput) => string | undefined;
};
export type ChartBlock = { line: number; input: ChartInput };
/** `height` is the drawing's own height in CSS pixels when it needs more than the kind's frame (app.css). */
type Frame = {
  kind: ChartInput["kind"];
  area?: boolean;
  title: string;
  subtitle?: string;
  height?: number | string;
  balanceFlow?: Extract<ChartInput, { kind: "balanceFlow" }>;
};
type Entry = { value: string; line: number };
type Cell = { raw: string; result: EvalResult };
type SourceData = { columns: string[]; rows: Cell[][]; implicit: boolean; entries?: NamedDataEntry[]; invalid?: boolean };
const TYPES = new Set(["line", "area", "bar", "pie", "donut", "scatter", "stat", "balanceFlow"]);
const escape = highlight.escape;
const scalarCell = (value: string | number | boolean, locale: string | undefined): Cell => {
  const raw = String(value);
  return {
    raw,
    result:
      typeof value === "string"
        ? evaluateTableCell(0, 0, { headers: ["value"], rows: [[raw]], currentRow: 0, currentCol: 0, locale })
        : { kind: "ok", value },
  };
};

/** Reads only local note data. Markdown table tokens match the Book table renderer's cell text. */
const namedSource = (
  markdown: string,
  namedBlocks: ReturnType<typeof extractNamedBlocks>,
  name: string,
  options: MarkdownChartOptions,
): SourceData | "duplicate" | null => {
  const matches = namedBlocks.filter((candidate) => candidate.name === name);
  // Two blocks of one name would make the chart pick one silently; named data and queries reject them too.
  if (matches.length > 1) return "duplicate";
  const block = matches[0];
  if (!block) return null;
  const source = markdown.slice(block.blockStart, block.blockEnd);
  const cell = (value: string | number) => scalarCell(value, options.locale);
  if (block.type === "table") {
    const table = Lexer.lex(source, { gfm: true, tokenizer: markdownTokenizer() }).find(
      (token): token is Tokens.Table => token.type === "table",
    );
    if (!table || table.type !== "table") return null;
    const columns = table.header.map((cell) => cell.text);
    const data = { headers: columns, rows: table.rows.map((row) => row.map((cell) => cell.text)) };
    // Count before evaluating formulas in a table that cannot fit the chart budget.
    const valueRows = data.rows.filter((row) => !isTotalRow(row));
    const rows =
      valueRows.length > options.maxValues
        ? valueRows
            .slice(0, options.maxValues + 1)
            .map((row) => row.map((cell) => ({ raw: cell, result: { kind: "ok" as const, value: cell } })))
        : evaluatePrettyTable(data, options)
            .filter((row) => !row.isTotalRow)
            .map((row) => row.cells);
    return { columns, rows, implicit: false };
  }
  if (block.type === "list") {
    const list = Lexer.lex(source, { gfm: true, tokenizer: markdownTokenizer() }).find(
      (token): token is Tokens.List => token.type === "list",
    );
    if (!list || list.type !== "list") return null;
    const rows = list.items.slice(0, options.maxValues + 1).map((item) => {
      // The last colon followed by a space ends the label, so times like 10:30 stay in it.
      const pair = item.text.match(/^([^\n]+):[ \t]+(\S.*)$/);
      return pair ? [cell(pair[1]!.trim()), cell(pair[2]!)] : [cell(item.text), cell("")];
    });
    return { columns: ["label", "value"], rows, implicit: true };
  }
  if (block.type === "data") {
    const parsed = parseNamedDataBlockResult(namedBlockBody(markdown, block));
    if (parsed.diagnostics.length) return { columns: [], rows: [], implicit: true, invalid: true };
    const entries = parsed.entries.filter((entry) => typeof entry.value === "number");
    return {
      columns: ["label", "value"],
      implicit: true,
      entries: parsed.entries,
      rows: entries.map((entry) => [cell(text.humanize(entry.key)), cell(typeof entry.value === "number" ? entry.value : "")]),
    };
  }
  return null;
};

const parseChart = (
  directive: ReturnType<typeof directives>[number],
  markdown: string,
  namedBlocks: ReturnType<typeof extractNamedBlocks>,
  sources: Map<string, SourceData | "duplicate" | null>,
  options: MarkdownChartOptions,
) => {
  const diagnostics: NotebookBlockDiagnostic[] = [];
  const top = new Map<string, Entry>();
  const tooltip = new Map<string, Entry>();
  const rows: { cells: Cell[]; line: number }[] = [];
  const add = (
    code: NotebookBlockDiagnosticCode,
    key: string,
    line = top.get(key)?.line ?? directive.line,
    params?: NotebookBlockDiagnostic["params"],
  ) => diagnostics.push({ code, line, path: key ? `chart.${key}` : "chart", ...(params ? { params } : {}) });
  const pair = (target: Map<string, Entry>, key: string, entry: Entry, path: string) => {
    if (target.has(key)) add("duplicate-key", path, entry.line);
    else target.set(key, entry);
  };
  let section = "";
  let rowsExceeded = false;
  for (const [index, source] of directive.body.entries()) {
    const line = directive.line + index + 1;
    if (!source.trim()) continue;
    const entry = source.match(/^([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/);
    if (entry) {
      const key = entry[1]!;
      section = "";
      if (
        ![
          "type",
          "title",
          "subtitle",
          "data",
          "columns",
          "rows",
          "x",
          "y",
          "label",
          "value",
          "format",
          "unit",
          "tooltip",
          "periods",
          "currency",
          "locale",
          "period",
        ].includes(key)
      ) {
        add("unknown-key", key, line);
        continue;
      }
      pair(top, key, { value: entry[2]!, line }, key);
      if (key === "rows" || key === "tooltip") {
        section = key;
        if (entry[2]!.trim()) add("invalid-type", key, line);
      }
      continue;
    }
    const row = section === "rows" ? source.match(/^ {2}- (.+)$/) : null;
    if (row) {
      if (rows.length >= options.maxValues) {
        if (!rowsExceeded) add("too-many-items", `rows.${rows.length}`, line, { limit: options.maxValues });
        rowsExceeded = true;
        continue;
      }
      const values = parseValue(row[1]!);
      if (!Array.isArray(values)) add("invalid-type", `rows.${rows.length}`, line);
      else rows.push({ cells: values.map((value) => scalarCell(value, options.locale)), line });
      continue;
    }
    const nested = section === "tooltip" ? source.match(/^ {2}([A-Za-z][A-Za-z0-9-]*):\s*(.*)$/) : null;
    if (nested) {
      const key = nested[1]!;
      if (!["label", "format", "unit"].includes(key)) add("unknown-key", `tooltip.${key}`, line);
      else pair(tooltip, key, { value: nested[2]!, line }, `tooltip.${key}`);
      continue;
    }
    add("unexpected-line", section, line);
  }
  if (!directive.closed) add("unclosed-block", "");
  const string = (key: string, entries = top): string | undefined => {
    const entry = entries.get(key);
    if (!entry) return undefined;
    const value = parseScalar(entry.value);
    if (typeof value === "string" && value.trim()) return value;
    add("invalid-type", entries === tooltip ? `tooltip.${key}` : key, entry.line);
    return undefined;
  };
  for (const key of ["type", "title"]) if (!top.has(key)) add("missing-key", key);
  const type = string("type");
  const title = string("title");
  const subtitle = string("subtitle");
  if (type && !TYPES.has(type)) add("invalid-type", "type");
  if (type === "balanceFlow") {
    let periods: unknown;
    try {
      periods = JSON.parse(top.get("periods")?.value ?? "");
    } catch {
      add("invalid-type", "periods");
    }
    for (const key of top.keys())
      if (!["type", "title", "subtitle", "periods", "currency", "locale", "period"].includes(key)) add("unknown-key", key);
    const parsed = options.schema.safeParse({
      kind: "balanceFlow",
      title,
      subtitle,
      periods,
      currency: string("currency"),
      locale: string("locale"),
    });
    if (!parsed.success)
      for (const issue of parsed.error.issues) {
        const index = issue.path[0] === "periods" && typeof issue.path[1] === "number" ? issue.path[1] : undefined;
        const period: unknown = index !== undefined && Array.isArray(periods) ? periods[index] : undefined;
        if (period && typeof period === "object" && "label" in period && typeof period.label === "string")
          add("chart-balance-period", issue.path.join("."), top.get("periods")?.line, { name: period.label });
        else add("invalid-type", String(issue.path[0] ?? "periods"));
      }
    if (diagnostics.length || !parsed.success) return { diagnostics };
    if (
      parsed.data.kind === "balanceFlow" &&
      parsed.data.periods.reduce((sum, p) => sum + p.inflows.length + p.outflows.length + 3, 0) > options.maxSeries * options.maxValues
    ) {
      add("too-many-items", "periods", undefined, { limit: options.maxSeries * options.maxValues });
      return { diagnostics };
    }
    return { diagnostics, block: { line: directive.line, input: parsed.data } };
  }
  for (const key of ["periods", "currency", "locale", "period"]) if (top.has(key)) add("unknown-key", key);

  let data: SourceData = { columns: [], rows: [], implicit: false };
  if (top.has("data")) {
    if (top.has("columns") || top.has("rows")) add("invalid-type", "data");
    const name = isNamedBlockHandle(top.get("data")!.value);
    if (!name) add("invalid-type", "data");
    else {
      if (!sources.has(name)) sources.set(name, namedSource(markdown, namedBlocks, name, options));
      const source = sources.get(name);
      if (source === "duplicate") add("duplicate-block", "data", undefined, { name });
      else if (!source) add("unknown-block", "data", undefined, { name });
      else if (source.invalid) add("invalid-source", "data", undefined, { name });
      else data = source;
    }
  } else if (top.has("columns") || top.has("rows")) {
    for (const key of ["columns", "rows"]) if (!top.has(key)) add("missing-key", key);
    const columns = parseValue(top.get("columns")?.value ?? "");
    if (
      !Array.isArray(columns) ||
      !columns.length ||
      !columns.every((column): column is string => typeof column === "string" && !!column.trim())
    ) {
      if (top.has("columns")) add("invalid-type", "columns");
    } else {
      if (new Set(columns).size !== columns.length) add("duplicate-key", "columns");
      data = { columns, rows: rows.map((row) => row.cells), implicit: false };
      rows.forEach((row, index) => {
        if (row.cells.length !== columns.length) add("invalid-type", `rows.${index}`, row.line);
      });
    }
  } else if (type !== "stat") add("missing-key", "data");
  const dataKey = top.has("data") ? "data" : "rows";
  if (data.rows.length > options.maxValues) add("too-many-items", dataKey, undefined, { limit: options.maxValues });
  if (diagnostics.length || !type || !title) return { diagnostics };

  const column = (key: string, defaultName?: string): string | undefined => {
    const name = top.has(key) ? string(key) : defaultName;
    if (name === undefined) add("missing-key", key);
    else if (!data.columns.includes(name)) add("unknown-column", key, undefined, { name });
    return name;
  };
  const cells = (name: string) => data.rows.map((row) => row[data.columns.indexOf(name)]!);
  // A column reports its first bad cell only: one fix at a time, never a diagnostic per row.
  const reported = new Set<string>();
  const once = (code: NotebookBlockDiagnosticCode, key: string, params: NotebookBlockDiagnostic["params"]) => {
    if (reported.has(`${code}:${key}:${params?.name}`)) return;
    reported.add(`${code}:${key}:${params?.name}`);
    add(code, key, undefined, params);
  };
  const numbers = (name: string, key: string) =>
    cells(name).map((cell, index) => {
      if (cell.result.kind === "ok" && typeof cell.result.value === "number" && Number.isFinite(cell.result.value))
        return cell.result.value;
      once("not-a-number", key, { name, row: index + 1 });
      return 0;
    });
  const labels = (name: string, key: string) =>
    cells(name).map((cell, index) => {
      if (cell.result.kind === "error") once("not-a-number", key, { name, row: index + 1 });
      return isFormula(cell.raw) && cell.result.kind === "ok" ? String(cell.result.value) : cell.raw.trim();
    });
  const readFormat = (entries: Map<string, Entry>): ChartNumberFormat | undefined => {
    let format: ChartNumberFormat | undefined;
    const name = string("format", entries);
    const unit = string("unit", entries);
    if (name === "number" || name === "percent") format = { style: name };
    else if (name && /^[A-Z]{3}$/.test(name)) format = { style: "currency", currency: name };
    else if (name) add("invalid-type", entries === tooltip ? "tooltip.format" : "format", entries.get("format")?.line);
    return unit ? { ...format, unit } : format;
  };
  // The chart's format writes its axis, printed values and tooltips; a tooltip format applies to tooltips first.
  const chartFormat = readFormat(top);
  const tooltipFormat = readFormat(tooltip);
  const format = tooltipFormat ?? chartFormat;
  const axisFormat = chartFormat ?? tooltipFormat;
  const namedValue = string("label", tooltip);
  let valueLabel: string | undefined;
  let mapped: unknown;
  const common = { title, ...(subtitle ? { subtitle } : {}) };
  if (type === "stat") {
    const raw = top.get("value");
    const value = raw ? parseScalar(raw.value) : undefined;
    if (typeof value === "number") mapped = { ...common, kind: "stat", value, format };
    else if (typeof value === "string" && data.entries?.some((entry) => entry.key === value)) {
      const index = data.entries.findIndex((entry) => entry.key === value);
      valueLabel = text.humanize(value);
      const entry = data.entries[index]!;
      if (typeof entry.value !== "number" || !Number.isFinite(entry.value))
        add("not-a-number", "value", raw?.line, { name: value, row: index + 1 });
      else mapped = { ...common, kind: "stat", value: entry.value, format };
    } else {
      const name = column("value", data.implicit ? "value" : undefined);
      if (name && !diagnostics.length) {
        if (!data.implicit) valueLabel = name;
        const values = numbers(name, "value");
        mapped = { ...common, kind: "stat", value: values.at(-1), ...(values.length >= 2 ? { sparkline: values } : {}), format };
      }
    }
  } else if (type === "pie" || type === "donut") {
    const label = column("label", data.implicit ? "label" : undefined);
    const value = column("value", data.implicit ? "value" : undefined);
    if (label && value && !diagnostics.length) {
      if (!data.implicit) valueLabel = value;
      const values = numbers(value, "value");
      mapped = { ...common, kind: type, data: labels(label, "label").map((label, i) => ({ label, value: values[i] })), format };
    }
  } else {
    const x = column("x", data.implicit ? "label" : undefined);
    const y = top.has("y") ? parseValue(top.get("y")!.value) : data.implicit ? "value" : undefined;
    const ys = typeof y === "string" ? [y] : y;
    if (!ys) add("missing-key", "y");
    else if (!Array.isArray(ys) || !ys.length || !ys.every((name) => typeof name === "string")) add("invalid-type", "y");
    else {
      for (const name of ys) if (!data.columns.includes(String(name))) add("unknown-column", "y", undefined, { name: String(name) });
      if (type === "bar" && ys.length > 1) add("chart-one-series", "y");
      if (ys.length > options.maxSeries) add("too-many-items", "y", undefined, { limit: options.maxSeries });
      if (x && !diagnostics.length) {
        // The implicit `label` and `value` of a list or data block are no names a reader wrote: the contract's own
        // localized value label stays.
        if (ys.length === 1 && !data.implicit) valueLabel = String(ys[0]);
        // Axis titles name what a reader wrote: the x column and the value, as the tooltip calls it.
        const valueTitle = namedValue ?? valueLabel;
        const yAxis =
          valueTitle || axisFormat
            ? { yAxis: { ...(valueTitle ? { label: valueTitle } : {}), ...(axisFormat ? { format: axisFormat } : {}) } }
            : {};
        if (type === "bar") {
          const values = numbers(String(ys[0]), "y");
          mapped = {
            ...common,
            kind: "bar",
            data: labels(x, "x").map((label, i) => ({ label, value: values[i] })),
            ...(data.implicit ? {} : { xAxis: { label: x } }),
            ...yAxis,
          };
        } else {
          const xs = cells(x).map((cell, i) => {
            if (cell.result.kind === "error") {
              once("not-a-number", "x", { name: x, row: i + 1 });
              return 0;
            }
            const value = cell.result.value;
            // Calendar validity is checked by the shared ChartDate schema below.
            if (typeof value === "number" || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/.test(value)))
              return value;
            once("chart-x-type", "x", { name: x });
            return 0;
          });
          mapped = {
            ...common,
            kind: type === "area" ? "line" : type,
            ...(type === "area" ? { area: true } : {}),
            ...(data.implicit ? {} : { xAxis: { label: x } }),
            ...yAxis,
            series: ys.map((name) => ({ label: name, data: numbers(String(name), "y").map((y, i) => ({ x: xs[i], y })) })),
          };
        }
      }
    }
  }
  const tooltipLabel = namedValue ?? valueLabel;
  const parsed = options.schema.safeParse({
    ...(typeof mapped === "object" && mapped !== null ? mapped : {}),
    ...(tooltipLabel || format ? { tooltip: { ...(tooltipLabel ? { label: tooltipLabel } : {}), ...(format ? { format } : {}) } } : {}),
  });
  if (diagnostics.length) return { diagnostics };
  if (!parsed.success) {
    const unsupported = new Set<string>();
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String);
      const first = path[0];
      // The axis and printed values share the format and value name with the tooltip; an issue points at the entry the
      // value came from, once.
      const yLabel = first === "yAxis" && path[1] === "label";
      const formatField = path.includes("unit") ? "unit" : "format";
      const fromTooltip =
        first === "tooltip" ||
        (first === "format" && !!tooltipFormat) ||
        (first === "yAxis" && (yLabel ? !!namedValue : path.includes("format") && !chartFormat));
      const tooltipField = fromTooltip ? ((first === "tooltip" && path[1] === "label") || yLabel ? "label" : formatField) : undefined;
      const key = tooltipField
        ? `tooltip.${tooltipField}`
        : first === "format" || (first === "yAxis" && path.includes("format"))
          ? formatField
          : first === "series"
            ? path.includes("x")
              ? "x"
              : "y"
            : first === "data" || first === "sparkline"
              ? dataKey
              : first === "xAxis"
                ? "x"
                : first === "yAxis"
                  ? "y"
                  : first === "kind"
                    ? "type"
                    : (first ?? "");
      const line = (tooltipField ? (tooltip.get(tooltipField)?.line ?? top.get("tooltip")?.line) : top.get(key)?.line) ?? directive.line;
      const id = `${line}:${key}`;
      if (unsupported.has(id)) continue;
      unsupported.add(id);
      add("chart-unsupported", key, line);
    }
    return { diagnostics };
  }
  if (options.drawingIssue?.(parsed.data)) {
    add("chart-unsupported", dataKey);
    return { diagnostics };
  }
  return { diagnostics, block: { line: directive.line, input: parsed.data } };
};

/**
 * Every chart block of a note, or with `line` only the one opening there: reading one block never resolves or draws
 * the others, and it still counts against the note's block budget.
 */
export const parseNotebookChartBlocks = (
  markdown: string,
  options: MarkdownChartOptions & { line?: number },
): { blocks: ChartBlock[]; diagnostics: NotebookBlockDiagnostic[] } => {
  const blocks: ChartBlock[] = [];
  const diagnostics: NotebookBlockDiagnostic[] = [];
  const namedBlocks = extractNamedBlocks(markdown);
  const sources = new Map<string, SourceData | "duplicate" | null>();
  for (const [index, directive] of directives(markdown)
    .filter((entry) => entry.type === "chart")
    .entries()) {
    if (options.line !== undefined && directive.line !== options.line) continue;
    if (index >= options.maxBlocks) {
      diagnostics.push({ code: "too-many-items", line: directive.line, path: "chart" });
      continue;
    }
    const result = parseChart(directive, markdown, namedBlocks, sources, options);
    diagnostics.push(...result.diagnostics);
    if (result.block) blocks.push(result.block);
  }
  return { blocks, diagnostics };
};

/** A cheap frame for an editor placeholder; it never resolves or draws data. */
export const chartBlockFrame = (body: string[], options: Pick<MarkdownChartOptions, "schema">): Frame | null => {
  const entries = new Map<string, string>();
  for (const line of body) {
    const pair = /^(type|title|subtitle|periods|currency|locale|period):\s*(.*)$/.exec(line);
    if (!pair) continue;
    if (entries.has(pair[1]!)) return null;
    entries.set(pair[1]!, pair[2]!);
  }
  const type = parseScalar(entries.get("type") ?? "");
  const title = parseScalar(entries.get("title") ?? "");
  const subtitle = entries.has("subtitle") ? parseScalar(entries.get("subtitle")!) : undefined;
  if (typeof type !== "string" || !TYPES.has(type) || typeof title !== "string" || (subtitle !== undefined && typeof subtitle !== "string"))
    return null;
  // Validate the shared header fields without reading data or drawing a chart.
  const header = options.schema.safeParse({ kind: "stat", title, subtitle, value: 0 });
  if (!header.success) return null;
  switch (type) {
    case "area":
      return { kind: "line", area: true, title: header.data.title, ...(header.data.subtitle ? { subtitle: header.data.subtitle } : {}) };
    case "balanceFlow": {
      let periods: unknown;
      try {
        periods = JSON.parse(entries.get("periods") ?? "");
      } catch {
        return null;
      }
      const parsed = options.schema.safeParse({
        kind: type,
        title,
        subtitle,
        periods,
        currency: parseScalar(entries.get("currency") ?? ""),
        ...(entries.has("locale") ? { locale: parseScalar(entries.get("locale")!) } : {}),
      });
      if (!parsed.success || parsed.data.kind !== "balanceFlow") return null;
      return { kind: type, title, subtitle, balanceFlow: parsed.data };
    }
    case "line":
    case "bar":
    case "scatter":
    case "pie":
    case "donut":
    case "stat":
      return { kind: type, title: header.data.title, ...(header.data.subtitle ? { subtitle: header.data.subtitle } : {}) };
    default:
      return null;
  }
};

/**
 * The height of a chart's drawing where it grows past the kind's frame: bar rows take one line per category, so many
 * categories make the drawing taller. The server and an editor placeholder read it from the same parsed block, so
 * both reserve the same box. Undefined for every other drawing, which fits the frame.
 */
export const notebookChartHeight = (input: ChartInput, locale: string): number | string | undefined => {
  const options = chartRenderOptions(input, locale, { legend: "outside" });
  if (options.kind === "balanceFlow") return balanceFlowHeight(options.periods);
  if (options.kind === "treemap") return 280;
  if (options.kind === "pareto") return paretoLayout(options).height;
  if (options.kind === "sankey") return sankeyFrame(options).height;
  if (options.kind === "bubble" || options.kind === "radar") return 280;
  if (options.kind === "hbar") return hbarLayout(options).height;
  if (options.kind === "heatmap" && options.layout === "calendar") return calendarViewportHeight(calendarLayout(options));
  if (options.kind === "waterfall" || options.kind === "area") return 280;
  if (options.kind !== "bar") return undefined;
  const layout = barChartLayout(options);
  return layout.layout === "rows" ? layout.height : undefined;
};

/**
 * The figure around a chart: title, subtitle, a place for the chart's controls and a viewport whose height comes from
 * the kind (app.css), or from `frame.height` where the drawing needs more. The editor draws the same frame with an
 * empty viewport while a preview loads, so the drawing never moves the text. `input` is the drawn chart for the browser enhancement (`notebook-charts.tsx`): it adds
 * tooltips, the table view and Copy data in place, so the controls' box is reserved here. Print frames have no controls.
 */
export const notebookChartFrameHtml = (
  frame: Frame,
  viewportHtml: string,
  options: { legend?: boolean; input?: ChartInput; print?: boolean; locale?: string } = {},
): string =>
  frame.balanceFlow
    ? renderBalanceFlowHtml(
        { ...frame.balanceFlow, locale: frame.balanceFlow.locale ?? options.locale },
        "loading",
        undefined,
        "chart",
        false,
        Boolean(options.print),
      )
    : `<figure class="notebook-book-chart"${typeof frame.height === "string" ? ' data-calendar="true" style="container-type:inline-size"' : ""} data-kind="${frame.kind === "line" && frame.area ? "area" : frame.kind}"${options.input ? ` data-chart="${escape(JSON.stringify(options.input))}"` : ""}><figcaption class="notebook-book-chart__header"><span class="notebook-book-chart__title">${escape(frame.title)}</span>${frame.subtitle ? `<span class="notebook-book-chart__subtitle">${escape(frame.subtitle)}</span>` : ""}</figcaption>${options.print ? "" : '<div class="notebook-book-chart__actions"></div>'}<div class="notebook-book-chart__viewport"${options.legend ? ' data-legend="true"' : ""}${frame.height ? ` style="--notebook-chart-height:${typeof frame.height === "number" ? `${frame.height}px` : frame.height}"` : ""}>${viewportHtml}</div></figure>`;

/** A chart's data as a note table: the PDF prints it below the figure, and the table view shows it in the frame. */
export const notebookChartTableHtml = (table: ChartTable, options: { label?: string; className?: string } = {}): string =>
  `<div class="md-table-wrap${options.className ? ` ${options.className}` : ""}"><table class="md-table"${options.label ? ` aria-label="${escape(options.label)}"` : ""}><thead><tr>${table.columns.map((col) => `<th scope="col">${escape(col.label)}</th>`).join("")}</tr></thead><tbody>${table.rows.map((row) => `<tr>${table.columns.map((col) => `<td><span${col.numeric ? ' class="md-align-right"' : ""}>${escape(row.cells[col.id] ?? "")}</span></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

/** Only the shared renderer supplies SVG. A failed drawing leaves the caller's source visible. */
export const renderNotebookChartFigure = (input: ChartInput, locale: string, options: { print?: boolean } = {}): string | null => {
  try {
    if (input.kind === "balanceFlow") {
      const drawing = chartRenderOptions(input, locale);
      if (drawing.kind === "balanceFlow")
        return renderBalanceFlowHtml(
          { ...drawing, title: input.title, subtitle: input.subtitle },
          "data",
          undefined,
          "chart",
          false,
          Boolean(options.print),
        );
    }
    const rows = chartRows(input, locale);
    const snapshot = prepareChartSnapshot(chartRenderOptions(input, locale, { legend: "outside" }), {
      key: ({ datum }) => chartMarkKey(datum),
      tooltip: ({ datum }) => {
        const row = rows.add(datum);
        return chartTooltip(rows.columns(), row, input);
      },
      reference: ({ datum }) => chartReferenceMark(input, datum),
    });
    if (!snapshot.marks.length) return null;
    const legend = chartLegend(input, locale);
    const t = chartBlockMessages.resolve([locale]).t;
    const valueField = input.kind === "area" ? (input.normalize ? "percent" : "value") : "y";
    let lastX = -Infinity;
    for (const mark of snapshot.marks) lastX = Math.max(lastX, mark.datum.anchor[0]);
    const sourceX = input.kind === "line" ? snapshot.svg.match(/data-line-default-x="([^"]+)"/)?.[1] : undefined;
    const legendValue = (index: number) => {
      const field = snapshot.marks
        .find(
          (mark) =>
            mark.datum.seriesIndex === index &&
            (sourceX === undefined
              ? mark.datum.anchor[0] === lastX
              : mark.datum.values.some((field) => field.key === "x" && field.value === Number(sourceX))),
        )
        ?.datum.values.find((field) => field.key === valueField);
      return field
        ? (field.formatted ??
            (typeof field.value === "number"
              ? new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(field.value)
              : field.value))
        : "—";
    };
    const legendHtml = legend.length
      ? `<ul class="k2b-chart-legend" aria-label="${escape(t.chartLegend)}">${legend.map((entry, index) => `<li><span class="k2b-chart-legend__swatch"${entry.style && entry.style !== "solid" ? ` data-style="${entry.style}"` : ""}${entry.reference ? ' data-reference="true"' : ""} style="--k2b-chart-legend-color:var(--stdlib-chart-c${(entry.color % 8) + 1})" aria-hidden="true"></span>${escape(entry.label)}${(input.kind === "line" && snapshot.svg.includes("data-line-details")) || input.kind === "area" ? `<b data-chart-legend-value data-series-index="${entry.seriesIndex ?? index}" data-field="${valueField}" data-default="${escape(legendValue(entry.seriesIndex ?? index))}">${escape(legendValue(entry.seriesIndex ?? index))}</b>` : ""}</li>`).join("")}</ul>`
      : "";
    const svg = options.print ? chartSvgWithUiPalette(snapshot.svg) : snapshot.svg;
    const viewport = `<div class="k2b-chart" data-chart-kind="${snapshot.kind}"><div class="k2b-chart__svg"${snapshot.stretch ? ' data-stretch="true"' : ""} style="${snapshot.minWidth ? `min-width:${options.print ? "0" : `${snapshot.minWidth}px`};max-width:${snapshot.maxWidth}px;aspect-ratio:${snapshot.width}/${snapshot.height};` : ""}--k2b-chart-width:${snapshot.width}px;--k2b-chart-height:${snapshot.height}px">${svg}</div></div>${legendHtml}`;
    const height =
      options.print && snapshot.maxWidth
        ? `calc(min(100cqw, ${snapshot.maxWidth}px) * ${snapshot.height / snapshot.width})`
        : notebookChartHeight(input, locale);
    const figure = notebookChartFrameHtml(height ? { ...input, height } : input, viewport, {
      legend: legend.length > 0,
      ...(options.print ? { print: true } : { input }),
    });
    if (!options.print) return figure;
    return `${figure}${notebookChartTableHtml(chartTable(input, locale))}`;
  } catch {
    return null;
  }
};
