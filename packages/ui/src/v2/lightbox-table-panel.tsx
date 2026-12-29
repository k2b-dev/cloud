import { For, type JSX, Show } from "solid-js";
import { useLightboxMessages } from "./lightbox-frame-messages";
import type { ActionMenu } from "./menu";
import { SegmentedControl } from "./segmented";
import { tipText } from "./tips";

export const auto = "auto";
export const encodings = [auto, "utf-8", "windows-1252", "utf-16le", "utf-16be"];
export const separators = [auto, ";", ",", "\t", "|"];
/** How a CSV file is read; `auto` finds it out from the file. */
export type CsvFormat = { charset: string; separator: string };

/** The sheets of a workbook with their rows; the open one is the same as in the tabs below the table. */
export function TableSheets(props: {
  sheets: readonly { sheet: string; data: readonly unknown[] }[];
  active: number;
  onOpen: (index: number) => void;
}): JSX.Element {
  const t = useLightboxMessages();
  return (
    <div class="k2-lightbox-sheets" role="group" aria-label={t().sheets}>
      <For each={props.sheets}>
        {(entry, index) => (
          <button
            type="button"
            data-k2-tip={tipText(entry.sheet)}
            aria-pressed={index() === props.active}
            onClick={() => props.onOpen(index())}
          >
            <span>{entry.sheet}</span>
            <small>{t().rows({ count: entry.data.length })}</small>
          </button>
        )}
      </For>
    </div>
  );
}

/** The separator, the encoding and the view of a CSV file; without `onText` only the first two, in a row above the table. */
export function TableFormat(props: {
  /** From the frame, which draws its own menus with it. */
  menu: typeof ActionMenu;
  format: CsvFormat;
  /** What the file is read with now: the choice, or what `auto` found. */
  found: CsvFormat;
  text?: boolean;
  /** What became of the last change, for a moment. */
  status: string;
  onFormat: (format: CsvFormat) => void;
  onText?: (text: boolean) => void;
}): JSX.Element {
  const t = useLightboxMessages();
  const label = (key: string) =>
    ({ [auto]: t().auto, ";": t().semi, ",": t().comma, "\t": t().tab, "|": t().pipe })[key] ?? key.toUpperCase();
  const choice = (key: keyof CsvFormat, name: string, options: readonly string[], disabled: boolean) => (
    <div class="k2-lightbox-field">
      <span aria-hidden="true">{name}</span>
      <props.menu
        name={name}
        title={name}
        disabled={disabled}
        items={[
          {
            title: "",
            choice: props.format[key],
            onChoose: (value) => props.onFormat({ ...props.format, [key]: value }),
            items: options.map((value) => ({ label: label(value), value })),
          },
        ]}
      >
        {props.format[key] === auto ? t().detected({ value: label(props.found[key]) }) : label(props.format[key])}
      </props.menu>
    </div>
  );
  return (
    <div class="k2-lightbox-format" data-row={props.onText ? undefined : ""} role="group" aria-label={t().format}>
      {choice("separator", t().delimiter, separators, props.text ?? false)}
      {choice("charset", t().encoding, encodings, false)}
      <Show when={props.onText}>
        {(onText) => (
          <div class="k2-lightbox-field">
            <span aria-hidden="true">{t().view}</span>
            <SegmentedControl
              wide
              label={t().view}
              value={props.text ? "text" : "table"}
              onChange={(value) => onText()(value === "text")}
              options={[
                { value: "table", label: t().asTable },
                { value: "text", label: t().asText },
              ]}
            />
          </div>
        )}
      </Show>
      <p role="status">{props.status}</p>
    </div>
  );
}
