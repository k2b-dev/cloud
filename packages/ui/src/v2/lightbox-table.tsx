import { files } from "@k2b/stdlib/browser";
import Papa from "papaparse";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useLocale } from "../intl/locale";
import { useLightboxMessages } from "./lightbox-frame-messages";
import type { Menu } from "./menu";
import { VirtualTableBody } from "./virtual-table-body";

type Sheet = { sheet: string; data: readonly (readonly unknown[])[] };
const storageKey = "cloud.csv.v1";
const auto = "auto";
const encodings = [auto, "utf-8", "windows-1252", "utf-16le", "utf-16be"];
const separators = [auto, ";", ",", "\t", "|"];
const column = (n: number): string => (n < 26 ? "" : column(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));

function preferences() {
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

export default function TablePreview(props: {
  menu: typeof Menu;
  workbook: boolean;
  name: string;
  data: Blob;
  onReady: () => void;
  onError: () => void;
}) {
  const t = useLightboxMessages(),
    locale = useLocale();
  const [format, setFormat] = createSignal(preferences());
  const [status, setStatus] = createSignal("");
  const [file, setFile] = createSignal<Uint8Array>();
  const [sheets, setSheets] = createSignal<readonly Sheet[]>([]);
  const [active, setActive] = createSignal(0);
  const [selected, setSelected] = createSignal("");
  const csv = createMemo(() => {
    const data = file();
    if (!data) return;
    const { charset, separator } = format();
    const encoding = charset === auto ? detect(data) : charset;
    const result = Papa.parse<string[]>(new TextDecoder(encoding).decode(data), {
      delimiter: separator === auto ? "" : separator,
      delimitersToGuess: [";", ",", "\t", "|"],
      skipEmptyLines: true,
    });
    return {
      sheet: props.name,
      data: result.data,
      delimiter: result.meta.delimiter,
      encoding,
      warning: result.errors.some((error) => error.type === "Quotes"),
    };
  });
  const sheet = createMemo(() => csv() ?? sheets()[active()]);
  let gone = false;
  onCleanup(() => {
    gone = true;
  });
  onMount(() => {
    const load = async () => {
      if (props.workbook) {
        const [{ default: read }, buffer] = await Promise.all([import("read-excel-file/browser"), props.data.arrayBuffer()]);
        if (gone) return;
        // Match the workbook reader's expanded XML budget before constructing the sheet data.
        await files.extractZip(new Uint8Array(buffer), { maxBytes: 128 * 1024 * 1024 });
        if (gone) return;
        const book = await read(buffer);
        if (!book.length) throw new Error("No sheets");
        if (!gone) setSheets(book);
      } else {
        const buffer = await props.data.arrayBuffer();
        if (!gone) setFile(new Uint8Array(buffer));
      }
    };
    void load().then(
      () => {
        if (!gone) props.onReady();
      },
      () => {
        if (!gone) props.onError();
      },
    );
  });
  const change = (key: "separator" | "charset", value: string) => {
    const next = { ...format(), [key]: value };
    setFormat(next);
    setSelected("");
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setStatus(t().saved);
    } catch {
      setStatus(t().onlyHere);
    }
  };
  const dates = createMemo(() => new Intl.DateTimeFormat(locale(), { timeZone: "UTC" }));
  const number = createMemo(() => new Intl.NumberFormat(locale(), { maximumFractionDigits: 15 }));
  const display = (value: unknown) =>
    value instanceof Date ? dates().format(value) : typeof value === "number" ? number().format(value) : String(value ?? "");
  const label = (key: string) =>
    key === auto
      ? t().auto
      : key === ";"
        ? t().semi
        : key === ","
          ? t().comma
          : key === "\t"
            ? t().tab
            : key === "|"
              ? t().pipe
              : key.toUpperCase();
  const selector = (key: "separator" | "charset", options: string[], detected: string) => (
    <props.menu
      variant="ghost"
      items={options.map((value) => ({ label: label(value), checked: value === format()[key], onClick: () => change(key, value) }))}
    >
      {key === "separator" ? t().delimiter : t().encoding} · {label(format()[key] === auto ? detected : format()[key])}
    </props.menu>
  );
  return (
    <div class="k2-lightbox-table">
      <Show when={csv()}>
        {(result) => (
          <div class="k2-lightbox-format">
            {selector("separator", separators, result().delimiter)}
            {selector("charset", encodings, result().encoding)}
            <small role="status">{result().warning ? t().formatProblem : status()}</small>
          </div>
        )}
      </Show>
      <Show keyed when={sheet()}>
        {(current) => {
          const count = current.data.reduce<number>((max, row) => Math.max(max, row.length), 0);
          // Keep only the columns in view and a neighbour on either side for arrow-key navigation.
          const cellWidth = 158;
          const [width, setWidth] = createSignal(0);
          const [offset, setOffset] = createSignal(0);
          const start = () => Math.max(0, offset() - 1);
          const end = () => Math.min(count, offset() + Math.ceil(width() / cellWidth) + 2);
          const columns = createMemo(() => Array.from({ length: Math.max(0, end() - start()) }, (_, i) => i + start()));
          const spacer = (n: number) => (
            <Show when={n > 0}>
              <td aria-hidden="true" style={{ width: `${n * cellWidth}px` }} />
            </Show>
          );
          const measure = (grid: HTMLDivElement) => {
            const resize = new ResizeObserver(([entry]) => {
              if (entry) setWidth(entry.contentRect.width);
            });
            resize.observe(grid);
            onCleanup(() => resize.disconnect());
          };
          const rows = current.data.map((cells, index) => ({ id: String(index + 1), cells }));
          return (
            <Show when={rows.length} fallback={<p>{t().blank}</p>}>
              <div ref={measure} class="k2-lightbox-grid" onScroll={(e) => setOffset(Math.floor(e.currentTarget.scrollLeft / cellWidth))}>
                <table
                  aria-label={current.sheet}
                  aria-rowcount={rows.length + 1}
                  aria-colcount={count + 1}
                  style={{ width: `${54 + count * cellWidth}px` }}
                >
                  <thead>
                    <tr>
                      <th />
                      {spacer(start())}
                      <For each={columns()}>
                        {(i) => (
                          <th scope="col" aria-colindex={i + 2}>
                            {column(i)}
                          </th>
                        )}
                      </For>
                      {spacer(count - end())}
                    </tr>
                  </thead>
                  <VirtualTableBody
                    items={rows}
                    columns={columns().length + 1 + Number(start() > 0) + Number(end() < count)}
                    rowKey={(row) => row.id}
                    estimate={() => 32}
                    row={(get) => (
                      <tr class="k2-lightbox-row">
                        <th scope="row">{get().id}</th>
                        {spacer(start())}
                        <For each={columns()}>
                          {(i) => {
                            const row = get();
                            const value = display(row.cells[i]),
                              key = column(i) + row.id;
                            return (
                              <td aria-colindex={i + 2}>
                                <button
                                  type="button"
                                  aria-label={key + " " + value}
                                  aria-pressed={selected() === key}
                                  title={value}
                                  tabIndex={selected() === key || (!selected() && key === "A1") ? 0 : -1}
                                  onFocus={() => setSelected(key)}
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
                                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const tr = e.currentTarget.closest("tr");
                                      const next = e.key === "ArrowDown" ? tr?.nextElementSibling : tr?.previousElementSibling;
                                      next?.querySelector<HTMLButtonElement>(`td[aria-colindex="${i + 2}"] button`)?.focus();
                                    }
                                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      const el =
                                        e.key === "ArrowRight"
                                          ? e.currentTarget.parentElement?.nextElementSibling?.firstChild
                                          : e.currentTarget.parentElement?.previousElementSibling?.firstChild;
                                      if (el instanceof HTMLButtonElement) el.focus();
                                    }
                                  }}
                                >
                                  {value}
                                </button>
                              </td>
                            );
                          }}
                        </For>
                        {spacer(count - end())}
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
        <div class="k2-lightbox-tabs">
          <For each={sheets()}>
            {(entry, index) => (
              <button
                type="button"
                aria-pressed={index() === active()}
                onClick={() => {
                  setActive(index());
                  setSelected("");
                }}
              >
                {entry.sheet}
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
