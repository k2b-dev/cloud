import { files } from "@k2b/stdlib/browser";
import Papa from "papaparse";
import { batch, createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { auto, type CsvFormat, encodings, separators, TableFormat, TableSheets } from "./lightbox-table-panel";
import type { ActionMenu, MenuEntry } from "./menu";
import { tipText } from "./tips";
import { VirtualTableBody } from "./virtual-table-body";

type Sheet = { sheet: string; data: readonly (readonly unknown[])[] };
const storageKey = "cloud.csv.v1";
/** The least and the most a column takes, the padding of its cells included; a longer value ends in "…". */
const COLUMN = { least: 120, most: 480, padding: 28, letter: 9 };
const ROW = 31;
/** A number as a CSV file writes one, such as 1204, 12,5 or 3.612,00; never a date. */
const NUMERIC = /^-?(?:\d+(?:[.,]\d+)?|\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/;
const column = (n: number): string => (n < 26 ? "" : column(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));

function preferences(): CsvFormat {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (value && typeof value === "object")
      return {
        charset: "charset" in value && typeof value.charset === "string" && encodings.includes(value.charset) ? value.charset : auto,
        separator:
          "separator" in value && typeof value.separator === "string" && separators.includes(value.separator) ? value.separator : auto,
      };
  } catch {
    /* Storage is optional. */
  }
  return { charset: auto, separator: auto };
}

function detect(data: Uint8Array) {
  if (data[0] === 255 && data[1] === 254) return "utf-16le";
  if (data[0] === 254 && data[1] === 255) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

const columnsOf = (data: Sheet["data"]) => data.reduce<number>((most, row) => Math.max(most, row.length), 0);

/** The rows and columns of a CSV file, or the sheets of a workbook. */
export type TableMeasure = { rows: number; columns: number } | { sheets: number };
/** What the viewer offers for a table outside of it; `onChosen` runs once a person has chosen a sheet. */
export type TableControls = {
  /** The sheets of a workbook or the settings of a CSV file, for the panel. */
  Settings: (props: { onChosen?: () => void }) => JSX.Element;
  /** The open sheet of a workbook, and the choice of all of them; a workbook with one sheet has none. */
  sheets?: () => { name: string; entries: MenuEntry[] };
};

/** The width each column needs: of its longest values and its heading row, measured with the page's own type. */
function measureColumns(data: Sheet["data"], count: number, display: (value: unknown, column: number) => string) {
  const context = document.createElement("canvas").getContext("2d");
  const family = getComputedStyle(document.querySelector(".k2-lightbox") ?? document.body).fontFamily;
  const text = (value: string, weight: number) => {
    if (!context) return value.length * COLUMN.letter;
    context.font = `${weight} 13px ${family}`;
    return context.measureText(value).width;
  };
  return Array.from({ length: count }, (_, i) => {
    // The widest value is among the longest ones, and for numbers among the least and the greatest; measuring every
    // value of a large file would hold the page.
    const longest: { size: number; value: unknown }[] = [];
    let least = 0;
    let greatest = 0;
    for (let index = 1; index < data.length; index++) {
      const value = data[index]?.[i];
      if (value === undefined || value === null) continue;
      if (typeof value === "number") {
        least = Math.min(least, value);
        greatest = Math.max(greatest, value);
      }
      const size = String(value).length;
      if (longest.length === 3 && size <= (longest[2]?.size ?? 0)) continue;
      longest.push({ size, value });
      longest.sort((a, b) => b.size - a.size);
      longest.length = Math.min(longest.length, 3);
    }
    const values = [...longest.map((entry) => entry.value), ...(least || greatest ? [least, greatest] : [])];
    const widest = Math.max(text(display(data[0]?.[i], i), 600), ...values.map((value) => text(display(value, i), 400)));
    return Math.min(COLUMN.most, Math.max(COLUMN.least, Math.ceil(widest) + COLUMN.padding));
  });
}

export default function TablePreview(props: {
  menu: typeof ActionMenu;
  /** The small viewer has no panel for the settings. */
  compact?: boolean;
  workbook: boolean;
  name: string;
  /** Another one is a newer state of the table: the shown rows stay until it is read. */
  data: Blob;
  onReady: () => void;
  onError: () => void;
  /** The size of the table, also after another separator or a newer state changed it. */
  onMeasure: (measure: TableMeasure) => void;
  onSettings: (controls: TableControls | undefined) => void;
}) {
  const t = useLightboxMessages(),
    locale = useLocale();
  const [format, setFormat] = createSignal(preferences());
  const [asText, setAsText] = createSignal(false);
  const [status, setStatus] = createSignal("");
  let noted: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(noted));
  /** Says for a moment what became of a changed setting. */
  const note = (text: string) => {
    clearTimeout(noted);
    setStatus(text);
    noted = setTimeout(() => setStatus(""), 3200);
  };
  const [file, setFile] = createSignal<Uint8Array>();
  const [sheets, setSheets] = createSignal<readonly Sheet[]>([]);
  const [active, setActive] = createSignal(0);
  /** The marked cell, counted from the first; its column and row are marked with it. */
  const [selected, setSelected] = createSignal({ column: 0, row: 0 });
  const first = () => {
    place = { left: 0, top: 0 };
    setSelected({ column: 0, row: 0 });
  };
  const text = createMemo(() => {
    const data = file();
    if (!data) return;
    const { charset } = format();
    const encoding = charset === auto ? detect(data) : charset;
    return { encoding, content: new TextDecoder(encoding).decode(data) };
  });
  const csv = createMemo(() => {
    const read = text();
    if (!read) return;
    const { separator } = format();
    const result = Papa.parse<string[]>(read.content, {
      delimiter: separator === auto ? "" : separator,
      delimitersToGuess: [";", ",", "\t", "|"],
      skipEmptyLines: true,
    });
    return {
      sheet: props.name,
      data: result.data,
      delimiter: result.meta.delimiter,
      warning: result.errors.some((error) => error.type === "Quotes"),
    };
  });
  const sheet = createMemo(() => csv() ?? sheets()[active()]);
  createEffect(() => {
    const table = csv();
    if (table) props.onMeasure({ rows: table.data.length, columns: columnsOf(table.data) });
    else if (sheets().length) props.onMeasure({ sheets: sheets().length });
  });
  let frame!: HTMLDivElement;
  /** Where the shown sheet is scrolled to, for its newer state. */
  let place = { left: 0, top: 0 };
  const restore = () => frame.querySelector(".k2-lightbox-grid")?.scrollTo(place.left, place.top);
  let shown: Blob | undefined;
  /** Shows a table that was read; a newer state keeps the sheet, the marked cell and the place if they still exist. */
  const show = (data: Blob, found: Uint8Array | readonly Sheet[]) => {
    const newer = shown !== undefined;
    const name = sheets()[active()]?.sheet;
    const held = frame.contains(document.activeElement);
    shown = data;
    batch(() => {
      const table = found instanceof Uint8Array ? undefined : found;
      const same = table?.findIndex((entry) => entry.sheet === name) ?? 0;
      if (newer && same < 0) first();
      setFile(found instanceof Uint8Array ? found : undefined);
      setSheets(table ?? []);
      setActive(Math.max(0, same));
      props.onReady();
    });
    if (newer) restore();
    if (!held || document.activeElement !== document.body) return;
    const { column, row } = selected();
    const cell = frame.querySelector<HTMLElement>(`[data-cell="${column}:${row}"]`) ?? frame.closest<HTMLElement>(".k2-lightbox-stage");
    cell?.focus({ preventScroll: true });
  };
  createEffect(
    on(
      () => props.data,
      (data) => {
        if (data === shown) return;
        let left = false;
        onCleanup(() => {
          left = true;
        });
        const load = async () => {
          if (!props.workbook) return new Uint8Array(await data.arrayBuffer());
          const [{ default: read }, buffer] = await Promise.all([import("read-excel-file/browser"), data.arrayBuffer()]);
          if (left) return;
          // Match the workbook reader's expanded XML budget before constructing the sheet data.
          await files.extractZip(new Uint8Array(buffer), { maxBytes: 128 * 1024 * 1024 });
          if (left) return;
          const book = await read(buffer);
          if (!book.length) throw new Error("No sheets");
          return book;
        };
        load().then(
          (found) => {
            if (found && !left) show(data, found);
          },
          () => {
            if (!left) props.onError();
          },
        );
      },
    ),
  );
  /** The same file cut or decoded in another way keeps its place, and the marked cell if it still exists. */
  const change = (next: CsvFormat) => {
    const kept = place;
    batch(() => {
      setFormat(next);
      const { column, row } = selected();
      if (column >= (csv()?.data[row]?.length ?? 0)) setSelected({ column: 0, row: 0 });
    });
    place = kept;
    restore();
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      note(t().saved);
    } catch {
      note(t().onlyHere);
    }
  };
  /** Another sheet starts at its first cell, whether a person chose it in the panel or below the table. */
  const open = (index: number) => {
    if (index === active()) return;
    setActive(index);
    first();
    frame.querySelector(`.k2-lightbox-tabs > button:nth-child(${index + 1})`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const settings = (table: NonNullable<ReturnType<typeof csv>>) => ({
    menu: props.menu,
    format: format(),
    found: { separator: table.delimiter, charset: text()?.encoding ?? "" },
    onFormat: change,
  });
  /** Once the found format did not fit, the small viewer keeps both settings for this file: nothing jumps after a choice. */
  const offered = createMemo<boolean>((before) => before || Boolean(props.compact && csv()?.warning), false);
  const Settings: TableControls["Settings"] = (own) => (
    <Show
      when={csv()}
      fallback={
        <TableSheets
          sheets={sheets()}
          active={active()}
          onOpen={(index) => {
            open(index);
            own.onChosen?.();
          }}
        />
      }
    >
      {(table) => (
        <TableFormat
          {...settings(table())}
          text={asText()}
          status={status()}
          onText={(text) => {
            setAsText(text);
            restore();
          }}
        />
      )}
    </Show>
  );
  const sheetList = () => ({
    name: sheets()[active()]?.sheet ?? "",
    entries:
      sheets().length > 1
        ? [
            {
              title: "",
              choice: String(active()),
              onChoose: (value: string) => open(Number(value)),
              items: sheets().map(({ sheet, data }, index) => ({
                label: sheet,
                value: String(index),
                meta: t().rows({ count: data.length }),
              })),
            },
          ]
        : [],
  });
  onMount(() => props.onSettings({ Settings, sheets: props.workbook ? sheetList : undefined }));
  onCleanup(() => props.onSettings(undefined));
  const dates = createMemo(() => new Intl.DateTimeFormat(locale(), { timeZone: "UTC" }));
  const number = createMemo(() => new Intl.NumberFormat(locale(), { maximumFractionDigits: 15 }));
  // an amount has at least two decimals and never fewer than the file: copying takes what stands in the cell
  const money = createMemo(() => new Intl.NumberFormat(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 15 }));
  const display = (value: unknown, amount: boolean) =>
    value instanceof Date
      ? dates().format(value)
      : typeof value === "number"
        ? (amount ? money() : number()).format(value)
        : String(value ?? "");
  const numeric = (value: unknown) => typeof value === "number" || (typeof value === "string" && NUMERIC.test(value));
  const rowCount = () => <span class="k2-lightbox-rows">{t().rows({ count: sheet()?.data.length ?? 0 })}</span>;
  return (
    <div ref={frame} class="k2-lightbox-table">
      <Show when={offered() && csv()}>
        {(table) => <TableFormat {...settings(table())} status={status() || (table().warning ? t().formatProblem : "")} />}
      </Show>
      <Show when={asText() && text()}>
        {(read) => (
          <pre class="k2-lightbox-source" tabIndex={0} role="document" aria-label={props.name}>
            {read().content}
          </pre>
        )}
      </Show>
      <Show keyed when={!asText() && sheet()}>
        {(current) => {
          const count = columnsOf(current.data);
          const amounts = (current.data[0] ?? []).map((cell) => typeof cell === "string" && /[€$£]/.test(cell));
          const amount = (i: number) => amounts[i] ?? false;
          // The widths come from the longest values once, so a column keeps its place while the rows scroll.
          const widths = measureColumns(current.data, count, (value, i) => display(value, amount(i)));
          const lefts = [0];
          for (const width of widths) lefts.push((lefts[lefts.length - 1] ?? 0) + width);
          const rowHead = Math.max(48, String(current.data.length).length * 8 + 28);
          // Keep only the columns in view and a neighbour on either side for arrow-key navigation.
          const [width, setWidth] = createSignal(0);
          const [left, setLeft] = createSignal(0);
          /** The column at `x`, counted from the start of the first one. */
          const at = (x: number) => {
            const next = lefts.findIndex((edge) => edge > x);
            return next === -1 ? count : Math.max(0, next - 1);
          };
          const start = createMemo(() => Math.max(0, at(left()) - 1));
          const end = createMemo(() => Math.min(count, at(left() + width()) + 2));
          const columns = createMemo(() => Array.from({ length: Math.max(0, end() - start()) }, (_, i) => i + start()));
          const between = (from: number, to: number) => (lefts[to] ?? 0) - (lefts[from] ?? 0);
          const spacer = (width: number) => (
            <Show when={width > 0}>
              <td aria-hidden="true" style={{ width: `${width}px` }} />
            </Show>
          );
          const measure = (grid: HTMLDivElement) => {
            const resize = new ResizeObserver(([entry]) => {
              if (entry) setWidth(entry.contentRect.width);
            });
            resize.observe(grid);
            onCleanup(() => resize.disconnect());
          };
          /** Marks the neighbour cell and brings it fully into view, clear of the headings. */
          const go = (grid: Element | null, column: number, row: number) => {
            if (column < 0 || column >= count || row < 0 || row >= current.data.length) return;
            const cell = grid?.querySelector<HTMLButtonElement>(`[data-cell="${column}:${row}"]`);
            cell?.focus({ preventScroll: true });
            cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
          };
          const rows = current.data.map((cells, index) => ({ id: String(index + 1), index, cells }));
          return (
            <Show when={rows.length} fallback={<p class="k2-lightbox-blank">{t().blank}</p>}>
              <div
                ref={measure}
                class="k2-lightbox-grid"
                onScroll={(e) => {
                  const { scrollLeft: left, scrollTop: top } = e.currentTarget;
                  place = { left, top };
                  setLeft(left);
                }}
              >
                <table
                  aria-label={current.sheet}
                  aria-rowcount={rows.length + 1}
                  aria-colcount={count + 1}
                  style={{ width: `${rowHead + between(0, count)}px` }}
                >
                  <thead>
                    <tr>
                      <th style={{ width: `${rowHead}px` }} />
                      {spacer(between(0, start()))}
                      <For each={columns()}>
                        {(i) => (
                          <th
                            scope="col"
                            aria-colindex={i + 2}
                            data-axis={selected().column === i ? "" : undefined}
                            style={{ width: `${widths[i]}px` }}
                          >
                            {column(i)}
                          </th>
                        )}
                      </For>
                      {spacer(between(end(), count))}
                    </tr>
                  </thead>
                  <VirtualTableBody
                    items={rows}
                    columns={columns().length + 1 + Number(start() > 0) + Number(end() < count)}
                    rowKey={(row) => row.id}
                    estimate={() => ROW}
                    row={(get) => (
                      <tr class="k2-lightbox-row" data-first={get().index === 0 ? "" : undefined}>
                        <th scope="row" data-axis={selected().row === get().index ? "" : undefined}>
                          {get().id}
                        </th>
                        {spacer(between(0, start()))}
                        <For each={columns()}>
                          {(i) => {
                            const row = get();
                            const value = display(row.cells[i], amount(i));
                            const marked = () => selected().column === i && selected().row === row.index;
                            return (
                              <td aria-colindex={i + 2}>
                                <button
                                  type="button"
                                  data-cell={`${i}:${row.index}`}
                                  data-numeric={numeric(row.cells[i]) ? "" : undefined}
                                  aria-label={`${column(i)}${row.id} ${value}`}
                                  aria-pressed={marked()}
                                  title={value}
                                  tabIndex={marked() ? 0 : -1}
                                  onFocus={() => setSelected({ column: i, row: row.index })}
                                  onClick={(e) => {
                                    // Safari gives a pressed button no focus, and the arrow keys go on from here
                                    e.currentTarget.focus({ preventScroll: true });
                                    setSelected({ column: i, row: row.index });
                                  }}
                                  onKeyDown={(e) => {
                                    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "c") {
                                      e.preventDefault();
                                      const button = e.currentTarget;
                                      const highlight = () => {
                                        const range = document.createRange();
                                        range.selectNodeContents(button);
                                        getSelection()?.addRange(range);
                                      };
                                      if (navigator.clipboard) void navigator.clipboard.writeText(value).catch(highlight);
                                      else highlight();
                                    }
                                    const [across, down] = {
                                      ArrowLeft: [-1, 0],
                                      ArrowRight: [1, 0],
                                      ArrowUp: [0, -1],
                                      ArrowDown: [0, 1],
                                    }[e.key] ?? [0, 0];
                                    if (!across && !down) return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                    go(e.currentTarget.closest("table"), i + (across ?? 0), row.index + (down ?? 0));
                                  }}
                                >
                                  {value}
                                </button>
                              </td>
                            );
                          }}
                        </For>
                        {spacer(between(end(), count))}
                      </tr>
                    )}
                  />
                </table>
              </div>
            </Show>
          );
        }}
      </Show>
      <Show when={sheets().length}>
        <div class="k2-lightbox-tabs" data-sheets="">
          <For each={sheets()}>
            {(entry, index) => (
              <button type="button" data-k2-tip={tipText(entry.sheet)} aria-pressed={index() === active()} onClick={() => open(index())}>
                {entry.sheet}
              </button>
            )}
          </For>
          {rowCount()}
        </div>
      </Show>
      {/* the settings that help stand in the panel, which can be closed */}
      <Show when={!props.compact && !asText() && csv()?.warning}>
        <div class="k2-lightbox-tabs">
          <span class="k2-lightbox-rows" role="status">
            {t().formatProblem}
          </span>
        </div>
      </Show>
    </div>
  );
}
