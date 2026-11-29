import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Chip } from "@k2b/ui/v2";
import { createMemo, type JSX, Show } from "solid-js";
import type { PublicField as Field, PublicGridRecord as GridRecord } from "../../../api/public-dto";
import type { FormatSpec } from "../../../contracts";
import { effectiveDisplayField } from "../../../lookup-display";
import { FieldValue } from "../table/FieldValue";
import { resolveFieldDisplay } from "../table/field-display";
import { choiceStatus, compactDate, compactNumber } from "./record-cell-format";

export type RecordCellProps = {
  field: Field;
  value: unknown;
  record: GridRecord;
  allFields: Field[];
  baseId: string;
  fieldsByTable: Record<string, Field[]>;
  relationLabels: Record<string, string>;
  dateConfig?: DateContext;
  /** The field's or the column's own format: it decides, as everywhere in Grids. */
  format?: FormatSpec;
  /** "Now" for the year of a day; the page passes the server's, so both render the same. */
  now: Date;
};

/**
 * A field's value as compact text, when its field sets no format of its own: an amount grouped in its currency's sign,
 * a day with its weekday. `null` for every other value, which shows as Grids shows it everywhere.
 */
export const compactFieldText = (options: {
  field: Field;
  value: unknown;
  fieldsByTable: Record<string, Field[]>;
  format?: FormatSpec;
  dateConfig?: DateContext;
  locale: string;
  now: Date;
}): string | null => {
  if (options.format) return null;
  // a lookup shows the value it reaches as that field would
  const display = effectiveDisplayField(options.field, options.fieldsByTable);
  const config = (display.config ?? {}) as Record<string, unknown>;
  if (display.type === "number") return compactNumber(options.value, config, options.locale);
  if (display.type === "date")
    return compactDate(
      options.value,
      { includeTime: config.includeTime === true, timeZone: options.dateConfig?.timeZone },
      options.locale,
      options.now,
    );
  return null;
};

/**
 * A record's value in a v2 table cell, at a glance: a choice as its state (a chip with dot and word), a person with a face, an
 * amount grouped in its currency's sign, a day with its weekday. A field with a format of its own, and every other
 * kind of value (links, files, codes, progress), show as `FieldValue` shows them.
 */
export function RecordCell(props: RecordCellProps): JSX.Element {
  const locale = useLocale();
  const fallback = () => (
    <FieldValue
      field={props.field}
      value={props.value}
      record={props.record}
      allFields={props.allFields}
      baseId={props.baseId}
      fieldsByTable={props.fieldsByTable}
      relationLabels={props.relationLabels}
      dateConfig={props.dateConfig}
      format={props.format}
      mode="table"
      linkLookup
      showBarcodeOpenAction
    />
  );
  // each computed once per cell (a getter prop would compute it again on every read): a table of 1,000 rows has
  // 12,000 cells; what a cell says in its own short text needs no display intent at all
  const own = createMemo(() =>
    compactFieldText({
      field: props.field,
      value: props.value,
      fieldsByTable: props.fieldsByTable,
      format: props.format,
      dateConfig: props.dateConfig,
      locale: locale(),
      now: props.now,
    }),
  );
  const intent = createMemo(() =>
    own() !== null
      ? undefined
      : resolveFieldDisplay({
          field: props.field,
          value: props.value,
          fieldsByTable: props.fieldsByTable,
          relationLabels: props.relationLabels,
          dateConfig: props.dateConfig,
          format: props.format,
          locale: locale(),
        }),
  );
  return (
    <Show when={own()} fallback={<Kind intent={intent()} value={props.value} fallback={fallback} />}>
      {(text) => text()}
    </Show>
  );
}

/** One person or group of a person field, as its kind: a person has a face (the column's `avatar`), a group none. */
export const principalKind = (value: unknown): "user" | "group" | undefined => {
  const only = Array.isArray(value) && value.length === 1 ? value[0] : undefined;
  if (typeof only === "string") return "user";
  const type = only && typeof only === "object" ? (only as { type?: unknown }).type : undefined;
  return type === "user" || type === "group" ? type : undefined;
};

function Kind(props: { intent: ReturnType<typeof resolveFieldDisplay> | undefined; value: unknown; fallback: () => JSX.Element }) {
  const intent = () => props.intent;
  const choice = () => {
    const current = intent();
    return current?.kind === "select" && current.items.length === 1 ? current.items[0] : undefined;
  };
  const person = () => {
    const current = intent();
    const kind = principalKind(props.value);
    return current?.kind === "principal" && kind ? { name: current.text, kind } : undefined;
  };
  return (
    <Show
      when={choice()}
      fallback={
        <Show when={person()} fallback={props.fallback()}>
          {/* the face stands in the column's own place for it (`Column.avatar`); the cell says the name */}
          {(principal) => principal().name}
        </Show>
      }
    >
      {(item) => (
        // a state with its dot and word; a choice without a state is its word alone (colour only for a state)
        <Show when={choiceStatus(item().color)} fallback={item().label}>
          {(status) => <Chip status={status()}>{item().label}</Chip>}
        </Show>
      )}
    </Show>
  );
}
