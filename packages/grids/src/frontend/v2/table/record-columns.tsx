import {
  Avatar,
  Button,
  Chip,
  type Column,
  createTableLayout,
  Dot,
  type LayoutColumn,
  type TableGroup,
  type TableLayoutValue,
  Text,
} from "@k2b/ui/v2";
import { createMemo, Match, Show, Switch } from "solid-js";
import type { Row } from "../../../engine/base";
import type { Field } from "../../../engine/model";
import type { PageGroup } from "../../../engine/page";
import {
  choiceColor,
  computed,
  labelOf,
  numberText,
  numeric,
  personIdsOf,
  personName,
  recordTitle,
  type ValueWords,
  type ViewTable,
  valueText,
} from "../record-values";
import type { RecordsWords } from "../records-messages";
import { codeOf, filterableCode, STATE } from "./query";
import { type CellWrite, recordEditor } from "./record-editor";

type Options = {
  t: RecordsWords;
  table: ViewTable;
  words: ValueWords;
  sample: Row[];
  layout?: { key: string; initial?: TableLayoutValue };
  today: string;
  reversals: Record<string, string>;
  groups: PageGroup[];
  grouped?: string;
  order: (key: string) => Column<Row>["sort"];
  recordHref: (id: number) => string;
  save: CellWrite;
};

/**
 * Fields a row shows in a cell: everything that reads as one short value. Lists, long texts, files, app objects and
 * several people open with the record.
 */
const cellFields = (table: ViewTable) =>
  table.fields.filter(
    (field) =>
      field.type !== "list" &&
      field.type !== "longtext" &&
      field.type !== "file" &&
      field.type !== "app" &&
      !(field.type === "person" && field.multiple),
  );

/** The column a row's name and face stand in, its link: the first text or reference, else the first column. */
const leadOf = (fields: Field[]) => fields.find((field) => field.type === "text" || field.type === "reference") ?? fields[0];

// Table owns the scroll window, editable cells and actions. Grids supplies the field values,
// their presentation and the server's totals, including records in later pages.
export function createRecordColumns(props: Options) {
  // Page-specific people and titles change with the rows. Only the locale affects the editor definitions.
  const locale = createMemo(() => props.words.locale);
  const fields = createMemo(() =>
    cellFields(props.table).filter((f) => !(props.table.reversal && f.name === "reverses_id" && props.grouped !== f.name)),
  );
  const lead = createMemo(() => leadOf(fields()));
  const year = () => props.today.slice(0, 4);
  // a day of this year as the mockup writes it ("Mo., 30.11."), any other with its year
  const day = (value: unknown, time?: boolean) => {
    if (typeof value !== "string" || !value) return "";
    if (time || value.slice(0, 4) !== year()) return valueText({ name: "", type: "date", time }, value, props.words);
    return new Intl.DateTimeFormat(props.words.locale, { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(
      new Date(`${value.slice(0, 10)}T00:00:00Z`),
    );
  };
  const text = (field: Field, row: Row) =>
    field.type === "date" ? day(row[field.name], field.time) : valueText(field, row[field.name], props.words);
  const title = (row: Row) => recordTitle(props.table, row, props.words.titles);
  const final = (row: Row) => row.state === "final";
  // a finalised reversal names the original it cancels, a cancelled original the reversal: by the number's own part,
  // without the table's prefix, as the mockup writes them ("Storno zu 00209", "Storniert durch 00211")
  const other = (row: Row) => (final(row) ? props.reversals[String(row.id)] : undefined);
  const isReversal = (row: Row) => row.reverses_id !== null && row.reverses_id !== undefined;
  const reversed = (row: Row) => Boolean(other(row)) && !isReversal(row);
  const prefix = () => {
    const field = props.table.fields.find((entry) => entry.name === props.table.finalise?.sequence);
    return field?.type === "sequence" ? field.prefix : "";
  };
  const short = (number: string) => (prefix() && number.startsWith(prefix()) ? number.slice(prefix().length) : number);
  /** The phone's quiet line: the two next values that are no numbers, and its amount: the first number with a value. */
  const quiet = (row: Row) =>
    fields()
      .filter((field) => field !== lead() && !numeric(field) && text(field, row))
      .slice(0, 2);
  // the phone's amount: the last number a person or Code entered (a finalised invoice's Brutto), else the first number
  // Grids computed (a draft's Netto)
  const amount = (row: Row) => {
    const held = (entry: Field) => numeric(entry) && typeof row[entry.name] === "number" && row[entry.name] !== 0;
    const field =
      [...fields()].reverse().find((entry) => held(entry) && !computed(entry)) ?? fields().find((entry) => held(entry) && computed(entry));
    return field ? numberText(field, row[field.name], props.words.locale) : "";
  };
  const groupField = () =>
    fields().find((field) => field.name === props.grouped) ?? props.table.fields.find((field) => field.name === props.grouped);
  // the base keeps Ja/Nein as 1 and 0, a page's rows as true and false: one form for both sides
  const keyOf = (value: unknown) => JSON.stringify(typeof value === "boolean" ? Number(value) : (value ?? null));
  const groupKey = (row: Row) => (props.grouped ? keyOf(row[props.grouped]) : "");
  const groupLabel = (key: unknown) => {
    if (key === null || key === undefined || key === "") return props.t.without({ field: groupField() ? labelOf(groupField()!) : "" });
    if (props.grouped === STATE) return key === "final" ? props.t.stateFinal : props.t.stateDraft;
    const field = groupField();
    return field ? valueText(field, key, props.words) : String(key);
  };
  const groups = createMemo(() => new Map(props.groups.map((g) => [keyOf(g.key), g])));
  const group = (row: Row): TableGroup => {
    const key = groupKey(row);
    const value = row[props.grouped!];
    const totals = groups().get(key);
    const label = groupLabel(value);
    const field = groupField();
    return {
      key,
      head: () =>
        value != null && (field?.type === "reference" || field?.type === "person") ? (
          <Text>
            <Avatar name={label} decorative /> {label}
          </Text>
        ) : (
          label
        ),
      count: totals?.count.toLocaleString(props.words.locale),
      meta:
        (layout.space() ?? Infinity) < 600
          ? undefined
          : totals &&
            fields()
              .filter((field) => numeric(field) && totals.sums[field.name] !== undefined)
              .slice(0, 3)
              .map((field) => labelOf(field) + " " + numberText(field, totals.sums[field.name], props.words.locale))
              .join(" · "),
    };
  };

  /** The row's state: a dot and a word, a reversal with its original, a cancelled original struck through. */
  const State = (cell: { row: Row }) => (
    <Switch
      fallback={
        <Show when={!final(cell.row)} fallback={props.t.stateFinal}>
          <Text>
            <Dot /> {props.t.stateDraft}
          </Text>
        </Show>
      }
    >
      <Match when={reversed(cell.row)}>
        <Text muted>
          <s>{props.t.reversed}</s> <Text type="meta">{props.t.reversedBy({ number: short(other(cell.row)!) })}</Text>
        </Text>
      </Match>
      <Match when={other(cell.row)}>
        {(number) => (
          <Text>
            {props.t.reversalOf} <Text mono>{short(number())}</Text>
          </Text>
        )}
      </Match>
    </Switch>
  );

  const name = (row: Row) => (lead() && text(lead()!, row)) || title(row);
  function cell(field: Field, row: Row) {
    const value = field === lead() ? name(row) : text(field, row);
    const color = choiceColor(field, row[field.name]);
    if (color)
      return (
        <Chip tag color={color}>
          {value}
        </Chip>
      );
    if (field.type === "sequence" && value) return <Text mono>{value}</Text>;
    if (numeric(field) && (!row[field.name] || reversed(row))) return <Text muted>{value || "–"}</Text>;
    return value || "–";
  }
  const phone = (row: Row) => ({
    avatar: { name: name(row) },
    lines: [
      lead() ? cell(lead()!, row) : title(row),
      quiet(row)
        .map((f) => text(f, row))
        .join(" · "),
    ] as const,
    time: amount(row),
    marks: props.table.finalise ? <State row={row} /> : undefined,
  });

  // Let the name take all remaining space. Reveal supplementary fields in schema order,
  // accounting for the selection, record link and delete action as well.
  const layout = createTableLayout<Row>({
    ...props.layout,
    get columns() {
      const result: LayoutColumn<Row>[] = [];
      const main = lead();
      let needed = 160 + 44 + 80 + 36;
      const supplementary: { column: LayoutColumn<Row>; width: number }[] = [];
      const addWhenFits = (column: LayoutColumn<Row>, width: number) => {
        needed += width;
        result.push({ ...column, from: needed });
      };
      const add = (column: LayoutColumn<Row>, min: number, width: number) => {
        const primary = column.id === main?.name;
        const extra =
          !primary &&
          column.id !== STATE &&
          column.id !== props.grouped &&
          !props.sample.some((row) => row[column.id] !== null && row[column.id] !== undefined && row[column.id] !== "");
        const placed = { ...column, width: { min, default: width } };
        if (primary) result.unshift({ ...placed, rest: true, hideable: false });
        else if (extra) supplementary.push({ column: placed, width });
        else addWhenFits(placed, width);
      };
      const addState = () => add({ id: STATE, title: props.t.state, cell: (row) => <State row={row} /> }, 118, 164);
      let state = Boolean(props.table.finalise);
      for (const field of fields()) {
        if (state && numeric(field)) {
          addState();
          state = false;
        }
        const editor = props.table.canWrite ? recordEditor(field, props.t, locale(), props.save) : undefined;
        const key = codeOf(field.name);
        const column: LayoutColumn<Row> = {
          id: field.name,
          title: labelOf(field),
          cell: (row) => cell(field, row),
          align: numeric(field) ? "end" : "start",
          sort: props.order(key),
          filter: field.type === "date" && filterableCode(key) ? key : undefined,
          avatar:
            field === main
              ? (row) => (choiceColor(field, row[field.name]) ? undefined : { name: name(row) })
              : field.type === "person"
                ? (row) => {
                    const person = personIdsOf(row[field.name])[0];
                    return person ? { name: personName(person, props.words) } : undefined;
                  }
                : undefined,
          ...(editor
            ? { editor }
            : computed(field)
              ? { readOnlyReason: field.type === "sequence" ? props.t.numberOnFinalise : props.t.calculated }
              : {}),
        };
        if (field === main) add(column, 128, 192);
        else if (numeric(field)) add(column, 84, 108);
        else if (field.type === "sequence") add(column, 96, 132);
        else if (field.type === "date") add(column, 98, field.time ? 174 : 126);
        else add(column, 86, 154);
      }
      if (!main) result.unshift({ id: "grids_record", title: props.table.recordName, cell: title, rest: true, hideable: false });
      if (state) addState();
      // Empty fields remain available in the column menu, after fields holding data.
      for (const { column, width } of supplementary) addWhenFits(column, width);
      result.push({
        id: "grids_open",
        title: props.t.open,
        hideable: false,
        width: { fixed: 80 },
        cell: (row) => (
          <Button variant="ghost" icon="arrow-right" label={props.t.open + ": " + title(row)} href={props.recordHref(Number(row.id))} />
        ),
      });
      return result;
    },
  });
  return { layout, group, title, phone };
}
