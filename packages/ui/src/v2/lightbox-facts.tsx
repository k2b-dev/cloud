import { For, type JSX, Show } from "solid-js";
import { fileKindLabel } from "../content/FileTypeIcon";
import { fileViewExtension, formatFileViewSize } from "../content/file-view-preview";
import { useLocale } from "../intl/locale";
import { Icon } from "./icon";
import type { LightboxFact, LightboxItem } from "./lightbox";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { type FileSign, tabler } from "./lightbox-sign";

/** What a file says about itself once it is read; what stays unknown is left out. */
export type LightboxMeasure = {
  /** The size of the loaded file in bytes; it wins over the one of the application. */
  bytes?: number;
  pages?: number;
  /** The size of every page, in millimetres. */
  paper?: { width: number; height: number };
  pixels?: { width: number; height: number };
  seconds?: number;
  rows?: number;
  columns?: number;
  sheets?: number;
};

/** People know these by the program or the ending, not as a spreadsheet. */
const TABLES: Record<string, string> = { csv: "CSV", tsv: "TSV", xlsx: "Excel", xls: "Excel" };
/** A length as a player writes it: 0:07, 12:30, 1:02:03. */
const clock = (seconds: number) => {
  const whole = Math.round(seconds);
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, String(whole % 60).padStart(2, "0")];
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
};

/**
 * The details of a file: first the facts of the application, then what the file is. Its measure comes in with the file
 * and has its line from the start (`awaited`), so nothing moves.
 */
export const LightboxFacts = (props: {
  item: LightboxItem;
  sign: FileSign | undefined;
  /** The file will still say its measure. */
  awaited: boolean;
  measure: LightboxMeasure;
}): JSX.Element => {
  const t = useLightboxMessages();
  const locale = useLocale();
  /** What is shown is a picture of the file, such as one of a preview service: it says nothing about the file itself. */
  const standIn = () => {
    const [named, drawn] = [props.item.name, props.item.file?.path ?? ""].map(fileViewExtension);
    return Boolean(named && drawn && named !== drawn);
  };
  const measure = () => (standIn() ? {} : props.measure);
  const kind = () => {
    if (props.item.content) return;
    const path = standIn() ? props.item.name : (props.item.file?.path ?? props.item.name);
    return (
      TABLES[fileViewExtension(path)] ??
      fileKindLabel(
        { name: path.slice(path.lastIndexOf("/") + 1), mediaType: standIn() ? undefined : props.item.file?.mediaType },
        locale(),
      )
    );
  };
  const size = () => {
    const bytes = measure().bytes ?? props.item.file?.size;
    return bytes === undefined ? undefined : formatFileViewSize(bytes, locale());
  };
  const length = () => {
    const { seconds } = measure();
    return seconds ? t().length({ time: clock(seconds) }) : undefined;
  };
  const words = () => {
    const { pages, pixels, rows, columns, sheets } = measure();
    if (pages) return t().pageCount({ count: pages });
    if (sheets) return t().sheetCount({ count: sheets });
    if (rows !== undefined && columns !== undefined) return [t().rows({ count: rows }), t().columns({ count: columns })].join(" · ");
    return pixels ? t().pixels(pixels) : length();
  };
  const paper = () => {
    const size = measure().paper;
    return size && t().millimetres(size);
  };
  /** The measure, or its empty line while it is on its way. A file without one starts with its kind. */
  const lead = () => words() ?? (props.awaited && !standIn() ? "\u00a0" : (kind() ?? props.item.name));
  const rest = () =>
    [
      lead() === kind() ? undefined : kind(),
      paper(),
      measure().pixels ? length() : undefined,
      size(),
      props.item.content && props.item.meta,
    ]
      .filter(Boolean)
      .join(" · ");
  const value = (shown: NonNullable<LightboxFact["value"]>) => (typeof shown === "function" ? shown() : shown);
  return (
    <dl class="k2-lightbox-facts">
      <For each={props.item.facts}>
        {(fact) => (
          <Show when={fact.value}>
            {(shown) => (
              <div>
                <Show when={fact.icon}>{(icon) => <Icon name={tabler(icon()) ?? "info-circle"} />}</Show>
                <dt>{fact.label}</dt>
                <dd>{value(shown())}</dd>
              </div>
            )}
          </Show>
        )}
      </For>
      <div data-file="">
        <Show when={props.sign}>{(sign) => <Icon name={sign().icon} />}</Show>
        <dt>{t().file}</dt>
        <dd>{lead()}</dd>
        <Show when={rest()}>{(more) => <dd>{more()}</dd>}</Show>
      </div>
    </dl>
  );
};
