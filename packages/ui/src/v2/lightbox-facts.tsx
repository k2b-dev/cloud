import { For, type JSX, Show } from "solid-js";
import { fileKindLabel } from "../content/file-kind";
import { fileViewExtension, formatFileViewSize } from "../content/file-view-preview";
import { useLocale } from "../intl/locale";
import { Icon } from "./icon";
import type { LightboxFact, LightboxItem } from "./lightbox";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { type FileSign, kindSource, standIn, tabler } from "./lightbox-sign";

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

type Place = NonNullable<LightboxFact["place"]>;
/** The fact that stands at a place: the first that asks for it, also while it has no value yet. */
const placed = (item: LightboxItem, place: Place) => item.facts?.find((fact) => fact.place === place);
const shownValue = (value: NonNullable<LightboxFact["value"]>) => (typeof value === "function" ? value() : value);

/** The places that more than one fact of a file asks for; the viewer says so in development. */
export const crowdedPlaces = (item: LightboxItem): Place[] =>
  (["heading", "foot"] as const).filter((place) => (item.facts?.filter((fact) => fact.place === place).length ?? 0) > 1);

/** The fact at the lower edge of the panel, outside what scrolls. It has no line until its value is there. */
export const LightboxFoot = (props: { item: LightboxItem }): JSX.Element => (
  <Show when={placed(props.item, "foot")}>
    {(fact) => (
      <Show when={fact().value}>
        {(shown) => (
          <dl class="k2-lightbox-facts" data-foot="">
            <div>
              <Show when={fact().icon}>{(icon) => <Icon name={tabler(icon()) ?? "info-circle"} />}</Show>
              <dt>{fact().label}</dt>
              <dd>{shownValue(shown())}</dd>
            </div>
          </dl>
        )}
      </Show>
    )}
  </Show>
);

/**
 * The details of a file: the heading, then the facts of the application, then what the file is. Its measure comes in
 * with the file and has its line from the start (`awaited`), and a heading keeps its lines while its value is on the way,
 * so nothing moves.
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
  const measure = () => (standIn(props.item) ? {} : props.measure);
  const kind = () => {
    if (props.item.content) return;
    const source = kindSource(props.item);
    return TABLES[fileViewExtension(source.name)] ?? fileKindLabel(source, locale());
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
  const lead = () => words() ?? (props.awaited && !standIn(props.item) ? "\u00a0" : (kind() ?? props.item.name));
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
  const rows = () => props.item.facts?.filter((fact) => fact !== placed(props.item, "heading") && fact !== placed(props.item, "foot"));
  return (
    <dl class="k2-lightbox-facts">
      <Show when={placed(props.item, "heading")}>
        {(fact) => (
          <Show
            when={fact().value}
            fallback={
              // only its height: nothing to see or to hear
              <div data-heading="" data-awaited="" aria-hidden="true">
                <dt>{fact().label}</dt>
                <dd>{"\u00a0"}</dd>
              </div>
            }
          >
            {(shown) => (
              <div data-heading="">
                <dt>{fact().label}</dt>
                <dd>{shownValue(shown())}</dd>
              </div>
            )}
          </Show>
        )}
      </Show>
      <For each={rows()}>
        {(fact) => (
          <Show when={fact.value}>
            {(shown) => (
              <div>
                <Show when={fact.icon}>{(icon) => <Icon name={tabler(icon()) ?? "info-circle"} />}</Show>
                <dt>{fact.label}</dt>
                <dd>{shownValue(shown())}</dd>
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
