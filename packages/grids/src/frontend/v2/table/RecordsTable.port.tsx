import { Avatar, Check, Chip, Tools, VirtualTableBody } from "@k2b/ui/v2";
import { type Accessor, createMemo, For, type JSX, Match, Show, Switch } from "solid-js";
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
import { STATE } from "./query";

export type RecordsTableProps = {
  t: RecordsWords;
  table: ViewTable;
  titleField?: string | null;
  words: ValueWords;
  rows: Row[];
  /** Names what the table shows (its base, table and list state): it comes back to its place under it after a reload. */
  restoreKey: string;
  /** While the rows the table held before a reload or Back are read again: it comes back to its place after them. */
  loading?: boolean;
  /** The view's first page: which columns hold a value is read from it alone, so the columns stay as pages load. */
  sample: Row[];
  groups: PageGroup[];
  /** The number on the other side of a finalised reversal, by record id (the pages' `reversals`). */
  reversals: Record<string, string>;
  /** The field the rows are grouped by now. */
  grouped?: string;
  /** The field the rows are ordered by now, and whether downwards. */
  sorted: string;
  descending: boolean;
  /** The date the page shows days of the current year without their year for. */
  today: string;
  selected: ReadonlySet<number>;
  onSelect: (id: number, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  recordHref: (id: number) => string;
  /** The deeds at the end of a row (a v2 `Menu`, made by the screen). */
  actions: (row: Row, title: string) => JSX.Element;
  /** The last row: "N weitere" (a v2 control made by the screen), while more rows match. */
  more?: JSX.Element;
};

type GroupItem = { key: string; group: PageGroup };
type RowItem = { key: string; row: Row };

/**
 * Fields a row shows in a cell: everything that reads as one short value. Lists, long texts, files, app objects and
 * several people open with the record. Which columns a view shows is the view's own setting once views exist (slice 8).
 */
export const cellFields = (table: ViewTable) =>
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

/**
 * The records of a table view, ported from cloud-dev/grids-v2-neu v19 (part 1, `.tbl.tight`) for any table: a box to
 * select, the fields that read in one line as columns in the table's order (the state before the first number of a
 * table that finalises), the row's name with its face as its link, numbers right aligned, the row's deeds at its end under
 * the pointer. Group rows carry the group's count and the sums of its numbers over the whole group. On the phone each
 * row becomes two lines: the face and name, two quiet values under it, the first amount at its end (part 1, phone). A
 * drawing placed inside the screen's `Canvas`.
 */
export default function RecordsTable(props: RecordsTableProps) {
  // a column without a value on any loaded row says nothing and takes the room of the row's deeds; numbers and running
  // numbers keep theirs ("–" says the value is still to come)
  // the row's link stands in the first text or reference of the table, always, also when it is empty on a page
  // the link of a reversal to its original stands in the state ("Storno zu 00209"), not in a column of its own
  const cells = createMemo(() =>
    cellFields(props.table).filter((field) => !(props.table.reversal && field.name === "reverses_id" && props.grouped !== field.name)),
  );
  const lead = createMemo(() => cells().find((field) => field.name === props.titleField) ?? leadOf(cells()));
  // a column without a value on the view's first page says nothing and takes the room of the row's deeds; numbers and
  // running numbers keep theirs ("–" says the value is still to come). The view's first page decides, so later pages
  // never move the columns or the links.
  const fields = createMemo(() =>
    cells().filter(
      (field) =>
        field === lead() ||
        numeric(field) ||
        field.type === "sequence" ||
        props.grouped === field.name ||
        props.sample.some((row) => row[field.name] !== null && row[field.name] !== undefined && row[field.name] !== ""),
    ),
  );
  // the state stands before the first number, as in the mockup (Nr., Kunde, Datum, Zustand, Netto …)
  // The table lays out its columns fixed (VirtualTableBody): the window holds only some rows, and columns sized by their
  // content would change as it scrolls. A column of numbers, running numbers or days is as wide as its longest value on
  // the view's first page (the rows the mockup's table sized itself by), at least as wide as its head; the first page
  // decides, so later pages never move the columns, and a longer value later ends in "…". States, choices, Ja/Nein and
  // people have a width of their kind; the row's link and longer texts share the rest (port stylesheet, `data-col`).
  const columnOf = (field: Field) =>
    field === lead()
      ? undefined
      : numeric(field)
        ? "number"
        : field.type === "sequence" ||
            field.type === "date" ||
            field.type === "boolean" ||
            field.type === "select" ||
            field.type === "person"
          ? field.type
          : undefined;
  /**
   * The characters a column of numbers, running numbers or days is wide for (`data-chars`, port stylesheet), within its
   * kind's range.
   */
  const charsOf = (field: Field) => {
    const kind = columnOf(field);
    if (kind !== "number" && kind !== "sequence" && kind !== "date") return undefined;
    const longest = Math.max(
      0,
      ...props.sample.map((row) => (kind === "sequence" ? String(row[field.name] ?? "") : text(field, row)).length),
    );
    // the head's word (12 px, about 0.8 of a 13 px digit, or of a 12 px mono one) beside its order arrow (two characters)
    const head = Math.ceil(labelOf(field).length * (kind === "sequence" ? 1 : 0.8)) + 2;
    const [least, most] = kind === "sequence" ? [8, 18] : kind === "date" ? [11, 20] : [6, 14];
    return Math.min(most, Math.max(least, longest, head));
  };
  const stateBefore = () => (props.table.finalise ? (fields().find(numeric) ?? null) : undefined);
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
  const title = (row: Row) => recordTitle(props.table, row, props.words.titles, props.titleField);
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
  const allSelected = () => {
    const chosen = props.rows.filter((row) => props.selected.has(row.id as number)).length;
    return chosen > 0 && chosen === props.rows.length ? true : chosen > 0 ? ("mixed" as const) : false;
  };
  /** The phone's quiet line: the two next values that are no numbers, and its amount: the first number with a value. */
  const quiet = (row: Row) =>
    fields()
      .filter((field) => field !== lead() && !numeric(field) && text(field, row))
      .slice(0, 2);
  const amountField = createMemo(
    () => [...fields()].reverse().find((field) => numeric(field) && !computed(field)) ?? fields().find(numeric),
  );
  const amount = (row: Row) => {
    const field = amountField();
    if (!field) return "";
    return typeof row[field.name] === "number" ? numberText(field, row[field.name], props.words.locale) : "–";
  };
  const columns = () => Math.max(1, fields().length) + 2 + Number(!!props.table.finalise);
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
  const sums = (group: PageGroup) =>
    fields()
      .filter((field) => numeric(field) && typeof group.sums[field.name] === "number")
      .slice(0, 3)
      .map((field) => ` · ${labelOf(field)} ${numberText(field, group.sums[field.name], props.words.locale)}`)
      .join("");

  /** A group's head: made once for its key, it reads the group's count and sums as they change. */
  const GroupRow = (group: Accessor<PageGroup>) => {
    const label = () => groupLabel(group().key);
    const face = () => {
      const field = groupField();
      return group().key !== null && (field?.type === "reference" || field?.type === "person");
    };
    return (
      <tr class="gv-grp">
        <td colSpan={columns()}>
          <span class="gv-state">
            <Show
              when={face()}
              fallback={
                <>
                  <Show when={props.grouped === STATE}>
                    <span class="gv-dot" data-ok={group().key === "final" ? "" : undefined} />
                  </Show>
                  <b>{label()}</b>
                </>
              }
            >
              <Avatar name={label()} decorative />
              <b>{label()}</b>
            </Show>
            <span class="gv-grp-sums">
              {group().count.toLocaleString(props.words.locale)}
              {/* on the phone a group head is its name and count, as in the mockup */}
              <span class="gv-grp-more">{sums(group())}</span>
            </span>
          </span>
        </td>
      </tr>
    );
  };

  // the rows as the table draws them: a group's head before the first row of each group, with the group's count and sums
  const items = createMemo(() => {
    const out: (GroupItem | RowItem)[] = [];
    props.rows.forEach((row, index) => {
      const key = groupKey(row);
      if (props.grouped && (index === 0 || groupKey(props.rows[index - 1]!) !== key)) {
        const group = props.groups.find((entry) => keyOf(entry.key) === key);
        if (group) out.push({ key: `group:${key}`, group });
      }
      out.push({ key: `row:${String(row.id)}`, row });
    });
    return out;
  });

  /** The row's state (`.state`): a dot and a word, a reversal with its original, a cancelled original struck through. */
  const State = (cell: { row: Row }) => (
    <Switch
      fallback={
        <span class="gv-state" data-final={final(cell.row) ? "" : undefined}>
          <Show when={!final(cell.row)}>
            <span class="gv-dot" />
          </Show>
          {final(cell.row) ? props.t.stateFinal : props.t.stateDraft}
        </span>
      }
    >
      <Match when={reversed(cell.row)}>
        <span class="gv-state" data-void="">
          <b>{props.t.reversed}</b>
          <span class="gv-tiny">{props.t.reversedBy({ number: short(other(cell.row)!) })}</span>
        </span>
      </Match>
      <Match when={other(cell.row)}>
        {(number) => (
          <span class="gv-state" data-final="">
            {props.t.reversalOf}
            <span class="gv-mono">{short(number())}</span>
          </span>
        )}
      </Match>
    </Switch>
  );

  const Cell = (cell: { field: Field; row: Row }) => (
    <Switch fallback={<td>{text(cell.field, cell.row)}</td>}>
      <Match when={cell.field === lead()}>
        <td class="gv-c-lead">
          <a class="gv-cust" href={props.recordHref(cell.row.id as number)}>
            {/* the face leads one line on a wide screen and two on the phone (32 px there): the port's stylesheet shows one.
                A coloured choice is its own mark: a face beside it would only add a second colour */}
            <Show when={!choiceColor(cell.field, cell.row[cell.field.name])}>
              <span class="gv-face-one">
                <Avatar name={text(cell.field, cell.row) || title(cell.row)} decorative />
              </span>
              <span class="gv-face-two">
                <Avatar name={text(cell.field, cell.row) || title(cell.row)} decorative lines={2} />
              </span>
            </Show>
            <span class="gv-cust-main">
              <span class="gv-cust-nm">
                {/* a coloured choice that leads the row shows as its chip, as in its own column */}
                <Show when={choiceColor(cell.field, cell.row[cell.field.name])} fallback={text(cell.field, cell.row) || title(cell.row)}>
                  {(color) => (
                    <Chip tag color={color()}>
                      {text(cell.field, cell.row)}
                    </Chip>
                  )}
                </Show>
              </span>
              {/* the phone's second line */}
              <span class="gv-pmeta">
                <For each={quiet(cell.row)}>
                  {(field, index) => (
                    <>
                      {index() > 0 ? " · " : ""}
                      <Show when={field.type === "sequence" && final(cell.row)}>
                        <i class="ti ti-lock gv-lock" aria-hidden="true" />{" "}
                      </Show>
                      {text(field, cell.row)}
                    </>
                  )}
                </For>
              </span>
            </span>
            <span class="gv-pamt">{amount(cell.row)}</span>
          </a>
        </td>
      </Match>
      <Match when={choiceColor(cell.field, cell.row[cell.field.name])}>
        {(color) => (
          <td>
            <Chip tag color={color()}>
              {text(cell.field, cell.row)}
            </Chip>
          </td>
        )}
      </Match>
      <Match when={cell.field.type === "sequence"}>
        <td class={cell.row[cell.field.name] ? "gv-mono" : "gv-muted"}>
          <Show when={cell.row[cell.field.name]} fallback="–">
            <Show when={final(cell.row)}>
              <i class="ti ti-lock gv-lock" aria-hidden="true" />{" "}
            </Show>
            {String(cell.row[cell.field.name])}
          </Show>
        </td>
      </Match>
      <Match when={numeric(cell.field)}>
        <td
          class="gv-num"
          data-muted={typeof cell.row[cell.field.name] !== "number" || !cell.row[cell.field.name] || reversed(cell.row) ? "" : undefined}
        >
          {text(cell.field, cell.row) || "–"}
        </td>
      </Match>
      <Match when={cell.field.type === "person" && personIdsOf(cell.row[cell.field.name]).length === 1}>
        <td>
          <span class="gv-cust">
            <Avatar name={personName(personIdsOf(cell.row[cell.field.name])[0]!, props.words)} decorative />
            {text(cell.field, cell.row)}
          </span>
        </td>
      </Match>
      <Match when={cell.field.type === "boolean"}>
        <td>
          <Show when={cell.row[cell.field.name] === true} fallback={<span class="gv-muted">{text(cell.field, cell.row) || "–"}</span>}>
            <i class="ti ti-check" aria-hidden="true" /> {props.words.yes}
          </Show>
        </td>
      </Match>
    </Switch>
  );

  return (
    // every row of the table counts, its head too; while more rows match, their number is open
    <table data-port class="gv-tbl" aria-rowcount={props.more ? -1 : items().length + 1}>
      <thead>
        <tr>
          {/* the box column of the @k2b/ui table (Table select): its width, its box, no line after it */}
          <th class="gv-sel">
            <Check label={props.t.selectAll} labelHidden checked={allSelected()} onChange={(on) => props.onSelectAll(on)} />
          </th>
          <Show when={!lead()}>
            <th scope="col">{props.table.recordName}</th>
          </Show>
          <For each={fields()}>
            {(field) => (
              <>
                <Show when={stateBefore() === field}>
                  <th scope="col" data-col="state">
                    {props.t.state}
                  </th>
                </Show>
                <th
                  scope="col"
                  class={numeric(field) ? "gv-num" : undefined}
                  data-col={columnOf(field)}
                  data-chars={charsOf(field)}
                  data-sorted={props.sorted === field.name ? "" : undefined}
                  aria-sort={props.sorted === field.name ? (props.descending ? "descending" : "ascending") : undefined}
                >
                  {labelOf(field)}
                  <Show when={props.sorted === field.name}>
                    <i class={`ti ti-arrow-${props.descending ? "down" : "up"}`} aria-hidden="true" />
                  </Show>
                </th>
              </>
            )}
          </For>
          <Show when={stateBefore() === null}>
            <th scope="col" data-col="state">
              {props.t.state}
            </th>
          </Show>
          <th class="gv-w1 gv-acts-h">
            <span class="gv-sr">{props.t.actions}</span>
          </th>
        </tr>
      </thead>
      {/* only the rows in and near the view stand in the page (@k2b/ui VirtualTableBody); a group's head is an item */}
      <VirtualTableBody
        items={items()}
        rowKey={(item) => item.key}
        columns={columns()}
        // the port's rows: 44 px, a group's head 32 px; drawn rows are measured (58 px on the phone)
        estimate={(item) => ("group" in item ? 32 : 44)}
        restoreKey={props.restoreKey}
        loading={props.loading}
        row={(item) => {
          const entry = item();
          if ("group" in entry) return GroupRow(() => (item() as GroupItem).group);
          const row = () => (item() as RowItem).row;
          return (
            <tr data-selected={props.selected.has(row().id as number) ? "" : undefined} data-draft={final(row()) ? undefined : ""}>
              <td class="gv-sel">
                <Check
                  label={props.t.selectRow({ name: title(row()) })}
                  labelHidden
                  checked={props.selected.has(row().id as number)}
                  onChange={(on) => props.onSelect(row().id as number, on)}
                />
              </td>
              <Show when={!lead()}>
                <td class="gv-c-lead">
                  <a class="gv-cust" href={props.recordHref(row().id as number)}>
                    {title(row())}
                  </a>
                </td>
              </Show>
              <For each={fields()}>
                {(field) => (
                  <>
                    <Show when={stateBefore() === field}>
                      <td>
                        <State row={row()} />
                      </td>
                    </Show>
                    <Cell field={field} row={row()} />
                  </>
                )}
              </For>
              <Show when={stateBefore() === null}>
                <td>
                  <State row={row()} />
                </td>
              </Show>
              <td>
                <span class="gv-acts">
                  <Tools>{props.actions(row(), title(row()))}</Tools>
                </span>
              </td>
            </tr>
          );
        }}
      />
      <Show when={props.more}>
        <tbody>
          <tr class="gv-more">
            <td />
            <td colSpan={columns() - 1}>{props.more}</td>
          </tr>
        </tbody>
      </Show>
    </table>
  );
}
