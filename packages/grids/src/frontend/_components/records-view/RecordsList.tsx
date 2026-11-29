import type { DateContext } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { type Action, Avatar, Canvas, Empty, Icon, Pane } from "@k2b/ui/v2";
import { createMemo, For, type JSX, onCleanup, Show } from "solid-js";
import type { PublicField as Field, PublicGridRecord as GridRecord } from "../../../api/public-dto";
import type { ColumnSpec, SortSpec } from "../../../contracts";
import { effectiveDisplayField } from "../../../lookup-display";
import { recordDisplayTitle, recordTitleField } from "../records/record-display";
import { choiceOptions, currentOption, daysUntil, nextOption, recordFacts } from "../records/record-page-model";
import { resolveFieldDisplay } from "../table/field-display";
import { fieldDisplayFormat, formatFieldValueText } from "../table/field-value-format";
import { compactFieldText, principalKind, RecordCell } from "./RecordCell";
import { type ChoiceTone, choiceTone, compactNumber } from "./record-cell-format";
import { recordsScreenMessages } from "./screen-messages";

type ComputedColumn = Extract<ColumnSpec, { kind: "computed" }>;
const isComputed = (column: ColumnSpec): column is ComputedColumn => "kind" in column && column.kind === "computed";
const columnKey = (column: ColumnSpec) => (isComputed(column) ? column.id : column.fieldId);
const NUMERIC = new Set(["number", "percent", "duration", "rollup"]);
/** The classes that apply, or none at all (no empty `class` in the server's markup). */
const cls = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(" ") || undefined;

/** A choice field whose choices group the rows ("Nach Status"): a single choice. */
export const groupsRows = (field: Field) =>
  field.type === "select" && !field.deletedAt && (field.config as { multiple?: unknown }).multiple !== true;

export type RecordsListProps = {
  /** The name of the column and its scroll memory, so Back returns to the same place in the list. */
  label: string;
  scrollKey: string;
  /** A selection or the bin: the status row above the records in place of the toolbar. */
  status?: JSX.Element;
  /** What stands above the drawing: the base's live state, changed records, a failed read. */
  notices?: JSX.Element;
  /** The filter statements (`FilterBar`): with them the toolbar shows, with the count and the list's order. */
  filters?: JSX.Element;
  /** "22 von 128 Datensätzen" beside the filters; on the phone the shorter `phoneCount` ("22 Datensätze"). */
  count: string;
  phoneCount: string;
  /** The list's order and the grouping of its rows, and further filters, at the end of the count line. */
  shape?: JSX.Element;
  /** More rows than the page shows: the row at the end loads the next page of 100. */
  more?: { label: string; busy: boolean; onLoad: () => void };
  items: GridRecord[];
  fields: Field[];
  baseId: string;
  fieldsByTable: Record<string, Field[]>;
  relationLabels: Record<string, string>;
  /** A saved view's columns: they decide which fields show, their order, labels and formats. */
  viewColumns?: ColumnSpec[];
  selectedRecordId: string | null;
  recordHref: (record: GridRecord) => string;
  onOpenRecord: (record: GridRecord) => void;
  sort?: SortSpec[];
  /** Sorts by a field; absent where the order is fixed (a saved view, the bin). */
  onSort?: (fieldId: string, direction: "asc" | "desc") => void;
  bulkSelection?: {
    selectedIds: ReadonlySet<string>;
    onToggleRecord: (recordId: string, selected: boolean) => void;
    onToggleVisible: (selected: boolean) => void;
  };
  empty?: { icon: string; text: string; action?: Action };
  dateConfig?: DateContext;
  now?: string;
  /** A single choice field whose choices group the rows, each group under its state with its count and sum. */
  rowGroup?: Field;
};

/** One shown column: its field, how its cells read, and its head. */
type Shown = { column: ColumnSpec; field: Field; key: string; label: string; numeric: boolean; type: string };
/** What one cell shows; `fallback` cells show as Grids shows the value everywhere (`RecordCell`). */
type Cell =
  | { kind: "empty" }
  | { kind: "text"; text: string; mono?: boolean; muted?: boolean; overdue?: boolean }
  | { kind: "title"; text: string }
  | { kind: "state"; label: string; tone: ChoiceTone }
  | { kind: "person"; name: string; short: string }
  | { kind: "face"; name: string }
  | { kind: "list"; text: string; rest: number }
  | { kind: "fallback" };

/**
 * A table's records as the approved mockup draws them (`cloud-dev/w4-grids-rest` v3, section `p-table`; styles in
 * `styles/records.port.css`): the filter statements with the count and the list's order in one toolbar, a sticky grey
 * head, one 44 px row per record with its number in mono, its title, faces for customers and people, its state as dot
 * and word, overdue days in red and amounts in tabular figures; rows grouped under their state with count and sum; on
 * the phone two lines per record with a face and the amount. The rows come in cursor pages of 100 with a row that
 * loads the next. `@k2b/ui` gives the column, the filter bar, the faces, the icons and the empty state.
 */
export default function RecordsList(props: RecordsListProps) {
  const locale = useLocale();
  const t = () => recordsScreenMessages.resolve([locale()]).t;
  const now = createMemo(() => (props.now ? new Date(props.now) : new Date()));
  const timeZone = () => props.dateConfig?.timeZone;

  const computedField = (column: ComputedColumn): Field => ({
    id: column.id,
    tableId: props.fields[0]?.tableId ?? "",
    name: column.label,
    description: null,
    icon: "ti ti-calculator",
    type: "formula",
    config: { expression: column.expression },
    position: 0,
    required: false,
    presentable: false,
    hideInTable: false,
    defaultValue: null,
    indexed: false,
    uniqueConstraint: false,
    deletedAt: null,
    createdAt: "",
    updatedAt: "",
  });
  const formatOf = (column: ColumnSpec, field: Field) => fieldDisplayFormat(field, "format" in column ? column.format : undefined);

  /** The fields that show, in order: a view's columns decide, else every visible field by position. */
  const shown = createMemo((): Shown[] => {
    const entries: Array<{ column: ColumnSpec; field: Field }> = props.viewColumns
      ? (() => {
          const byId = new Map(props.fields.map((field) => [field.id, field]));
          return (props.viewColumns ?? []).flatMap((column): Array<{ column: ColumnSpec; field: Field }> => {
            if (isComputed(column)) return [{ column, field: computedField(column) }];
            const field = byId.get(column.fieldId);
            return field && !field.deletedAt ? [{ column, field }] : [];
          });
        })()
      : props.fields
          .filter((field) => !field.deletedAt && !field.hideInTable)
          .sort((a, b) => a.position - b.position)
          .map((field) => ({ column: { fieldId: field.id }, field }));
    return entries.map(({ column, field }) => {
      const display = effectiveDisplayField(field, props.fieldsByTable);
      return {
        column,
        field,
        key: columnKey(column),
        label: ("label" in column ? column.label?.trim() : "") || field.name,
        type: display.type,
        numeric: NUMERIC.has(display.type) || ["decimal", "percent"].includes(formatOf(column, field)?.kind ?? ""),
      };
    });
  });

  const titleField = createMemo(() => recordTitleField(props.fields));
  // the state and the due day as the record's head reads them: an overdue day is red while the state is not done
  const facts = createMemo(() => recordFacts(props.fields, titleField()?.id));
  const stateField = () => facts().find((fact) => fact.kind === "status")?.field;
  const dueField = () => facts().find((fact) => fact.kind === "due")?.field;
  const done = (record: GridRecord) => {
    const state = stateField();
    return (
      Boolean(record.finalizedAt) ||
      (state !== undefined && !nextOption(state, record.data[state.id]) && !!currentOption(state, record.data[state.id]))
    );
  };
  const plainText = (record: GridRecord, entry: Shown) =>
    compactFieldText({
      field: entry.field,
      value: record.data[entry.field.id],
      fieldsByTable: props.fieldsByTable,
      format: formatOf(entry.column, entry.field),
      dateConfig: props.dateConfig,
      locale: locale(),
      now: now(),
    }) ??
    formatFieldValueText({
      field: entry.field,
      value: record.data[entry.field.id],
      fieldsByTable: props.fieldsByTable,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      format: formatOf(entry.column, entry.field),
      locale: locale(),
    });

  /** A due day in words while it is near or past ("seit 2 Tagen", "gestern", "heute"), else as the cells read days. */
  const dueText = (record: GridRecord, entry: Shown): Cell => {
    const days = daysUntil(record.data[entry.field.id], now(), timeZone());
    if (days === undefined) return { kind: "empty" };
    const open = !done(record);
    if (days === 0) return { kind: "text", text: t().dueToday };
    if (days === -1) return { kind: "text", text: t().dueYesterday, overdue: open };
    if (days < 0) return { kind: "text", text: t().dueSince({ days: -days }), overdue: open };
    return { kind: "text", text: plainText(record, entry) };
  };

  const cellOf = (record: GridRecord, entry: Shown): Cell => {
    const value = record.data[entry.field.id];
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) return { kind: "empty" };
    if (entry.field.id === titleField()?.id) return { kind: "title", text: plainText(record, entry) };
    if (formatOf(entry.column, entry.field)) return { kind: "fallback" };
    if (entry.type === "id") return { kind: "text", text: plainText(record, entry), mono: true, muted: true };
    if (entry.field.id === dueField()?.id) return dueText(record, entry);
    if (entry.type === "object_list" && Array.isArray(value)) {
      // the rows of a list by their first words: "Bremsbelag, Kette +1"
      const names = value.flatMap((row) => {
        const first =
          row && typeof row === "object"
            ? Object.values(row as Record<string, unknown>).find((each) => typeof each === "string")
            : undefined;
        return typeof first === "string" && first.trim() ? [first.trim()] : [];
      });
      return names.length
        ? { kind: "list", text: names.slice(0, 2).join(", "), rest: value.length - Math.min(2, names.length) }
        : { kind: "fallback" };
    }
    const intent = resolveFieldDisplay({
      field: entry.field,
      value,
      fieldsByTable: props.fieldsByTable,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      locale: locale(),
    });
    if (intent.kind === "select" && intent.items.length === 1 && entry.type === "select") {
      const item = intent.items[0]!;
      return { kind: "state", label: item.label, tone: choiceTone(item.color) };
    }
    if (intent.kind === "select" && intent.items.length > 1)
      return {
        kind: "list",
        text: intent.items
          .slice(0, 2)
          .map((item) => item.label)
          .join(", "),
        rest: intent.items.length - 2,
      };
    if (intent.kind === "principal") {
      const kind = principalKind(value);
      // a person reads by the first name beside their face, as the team says it; a group by its name, without a face
      return kind === "user"
        ? { kind: "person", name: intent.text, short: intent.text.split(/\s+/)[0] ?? intent.text }
        : { kind: "text", text: intent.text };
    }
    if (intent.kind === "relation" && intent.items.length === 1) return { kind: "face", name: intent.items[0]!.label };
    if (intent.kind === "relation" && intent.items.length > 1)
      return {
        kind: "list",
        text: intent.items
          .slice(0, 2)
          .map((item) => item.label)
          .join(", "),
        rest: intent.items.length - 2,
      };
    if (intent.kind === "text" || entry.numeric) {
      const own = compactFieldText({
        field: entry.field,
        value,
        fieldsByTable: props.fieldsByTable,
        dateConfig: props.dateConfig,
        locale: locale(),
        now: now(),
      });
      if (own !== null) return { kind: "text", text: own };
      if (intent.kind === "text") return { kind: "text", text: intent.text };
    }
    return { kind: "fallback" };
  };

  /** The first sort by a field, which its column's head shows. */
  const fieldSort = () => {
    const first = props.sort?.[0];
    return first && "fieldId" in first ? first : undefined;
  };
  const ariaSort = (entry: Shown) => {
    const first = fieldSort();
    return first?.fieldId === entry.key ? (first.direction === "desc" ? "descending" : "ascending") : undefined;
  };

  const title = (record: GridRecord) =>
    recordDisplayTitle({
      fields: props.fields,
      record,
      fieldsByTable: props.fieldsByTable,
      relationLabels: props.relationLabels,
      dateConfig: props.dateConfig,
      viewColumns: props.viewColumns,
    });

  /** The rows in the order of their group's choice (stable inside a group), each group with its count and sum. */
  const figureColumn = createMemo(() => shown().find((entry) => entry.type === "number"));
  type Group = { key: string; label?: string; tone: ChoiceTone; count: string; sum: string | null; rows: GridRecord[] };
  const groups = createMemo((): Group[] => {
    const field = props.rowGroup;
    if (!field) return [{ key: "", tone: undefined, count: "", sum: null, rows: props.items }];
    const options = choiceOptions(field);
    const byKey = new Map<string, GridRecord[]>();
    for (const record of props.items) {
      const choice = currentOption(field, record.data[field.id])?.id ?? "";
      byKey.set(choice, [...(byKey.get(choice) ?? []), record]);
    }
    const figure = figureColumn();
    const number = new Intl.NumberFormat(locale());
    return [...options.map((option) => ({ key: option.id, option })), { key: "", option: undefined }].flatMap(({ key, option }) => {
      const rows = byKey.get(key) ?? [];
      if (!rows.length) return [];
      const total = figure
        ? rows.reduce((sum, record) => {
            const raw = record.data[figure.field.id];
            const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
            return sum + (Number.isFinite(value) ? value : 0);
          }, 0)
        : undefined;
      return [
        {
          key: key || "none",
          label: option?.label ?? t().withoutValue({ name: field.name }),
          tone: option ? choiceTone(option.color) : undefined,
          count: number.format(rows.length),
          sum:
            figure && total !== undefined
              ? compactNumber(total, effectiveDisplayField(figure.field, props.fieldsByTable).config ?? {}, locale())
              : null,
          rows,
        },
      ];
    });
  });

  /** A plain click opens the record in place; a click with a modifier opens its address as the browser does. */
  const follow = (event: MouseEvent, record: GridRecord) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    props.onOpenRecord(record);
  };
  const rowClick = (event: MouseEvent, record: GridRecord) => {
    // the row opens from anywhere but its own controls and links
    if ((event.target as Element).closest("a, button, input, label, [role=button]")) return;
    if (window.getSelection()?.toString()) return;
    props.onOpenRecord(record);
  };

  const bulk = () => props.bulkSelection;
  const allSelected = () => props.items.length > 0 && props.items.every((record) => bulk()?.selectedIds.has(record.id));
  const span = () => shown().length + (bulk() ? 2 : 1);

  /** The phone's row: a face (the customer, else the person), the title, a line of number · customer · due, the person and amount. */
  const personColumn = createMemo(() => shown().find((entry) => entry.type === "principal"));
  const faceColumn = createMemo(() => shown().find((entry) => entry.type === "relation") ?? personColumn());
  const phoneRow = (record: GridRecord) => {
    const cells = new Map(shown().map((entry) => [entry.key, cellOf(record, entry)]));
    const textOf = (entry: Shown | undefined) => {
      const cell = entry ? cells.get(entry.key) : undefined;
      if (!cell) return "";
      if (cell.kind === "text" || cell.kind === "title") return cell.text;
      if (cell.kind === "person" || cell.kind === "face") return cell.name;
      if (cell.kind === "state") return cell.label;
      if (cell.kind === "list") return cell.text;
      return entry ? plainText(record, entry).trim() : "";
    };
    const face = faceColumn();
    const person = personColumn() && personColumn() !== face ? personColumn() : undefined;
    const figure = figureColumn();
    const number = shown().find((entry) => entry.type === "id");
    const due = shown().find((entry) => entry.field.id === dueField()?.id);
    const dueCell = due ? cells.get(due.key) : undefined;
    const meta = [number, face].map(textOf).filter(Boolean);
    return {
      face: textOf(face),
      person: textOf(person),
      amount: figure ? textOf(figure) : "",
      meta: meta.join(" · "),
      due: dueCell?.kind === "text" ? dueCell : undefined,
    };
  };

  /**
   * The rows scroll under the toolbar with their head sticky, so the drawing scrolls itself; it keeps its place by the
   * column's `scrollKey` as the pane would, and a record opened and closed again returns to the same row.
   */
  const keepScroll = (element: HTMLDivElement) => {
    const key = `grids-records-scroll:${props.scrollKey}`;
    try {
      const top = Number(sessionStorage.getItem(key));
      if (top > 0) requestAnimationFrame(() => element.scrollTo({ top }));
    } catch {
      // without storage the list starts at its top
    }
    let frame = 0;
    const remember = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          sessionStorage.setItem(key, String(Math.round(element.scrollTop)));
        } catch {
          // without storage the place is not kept
        }
      });
    };
    element.addEventListener("scroll", remember, { passive: true });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", remember);
    });
  };

  /** A group's head: its state's dot, its name strong, how many rows it holds and (beside a wide table) their sum. */
  const groupLine = (group: Group, phone: boolean) => (group.sum && !phone ? `${group.count} · ${group.sum}` : group.count);

  return (
    <Pane label={props.label} scrollKey={props.scrollKey} status={props.status}>
      {props.notices}
      {/* The body is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-rest v3, p-table;
          styles in styles/records.port.css). @k2b/ui gives the column, the filter bar, the faces and the empty state. */}
      <Canvas label={props.label} height="fill">
        <div class="gr-records">
          <Show when={props.filters}>
            <div class="gr-wtool">
              <div class="gr-fbar">{props.filters}</div>
              <div class="gr-pstat">
                <span class="gr-count">
                  {/* "22 von 128 Datensätzen" with its leading figure strong; the phone says "22 Datensätze" */}
                  <For each={[props.count, props.phoneCount]}>
                    {(text, index) => {
                      const parts = /^([\d.,\s +]+)(.*)$/.exec(text);
                      return (
                        <span class={index() === 0 ? "gr-wide" : "gr-narrow"}>
                          <Show when={parts} fallback={text}>
                            {(match) => (
                              <>
                                <b>{match()[1]?.trim()}</b> {match()[2]?.trim()}
                              </>
                            )}
                          </Show>
                        </span>
                      );
                    }}
                  </For>
                </span>
                <Show when={props.shape}>
                  <span class="gr-tsep" aria-hidden="true" />
                  <span class="gr-order">{props.shape}</span>
                </Show>
              </div>
            </div>
          </Show>
          <Show
            when={!props.empty}
            fallback={
              <div class="gr-empty">
                <Empty {...(props.empty ?? { icon: "table", text: "" })} />
              </div>
            }
          >
            <div class="gr-scroll" ref={keepScroll}>
              <table class="gr-tbl" aria-label={props.label}>
                <thead>
                  <tr>
                    <Show when={bulk()}>
                      <th scope="col" class="gr-cbc">
                        <input
                          type="checkbox"
                          class="gr-cb"
                          aria-label={t().allRecords}
                          checked={allSelected()}
                          onChange={(event) => bulk()?.onToggleVisible(event.currentTarget.checked)}
                        />
                      </th>
                    </Show>
                    <For each={shown()}>
                      {(entry) => (
                        <th
                          scope="col"
                          class={cls(entry.numeric && "gr-num", !!ariaSort(entry) && "gr-sorted")}
                          aria-sort={ariaSort(entry)}
                        >
                          <Show when={props.onSort && !isComputed(entry.column)} fallback={entry.label}>
                            <button
                              type="button"
                              class="gr-sort"
                              onClick={() =>
                                props.onSort?.(
                                  entry.key,
                                  fieldSort()?.fieldId === entry.key && fieldSort()?.direction === "asc" ? "desc" : "asc",
                                )
                              }
                            >
                              {entry.label}
                              <Show when={ariaSort(entry)}>
                                {(direction) => <Icon name={direction() === "descending" ? "arrow-down" : "arrow-up"} />}
                              </Show>
                            </button>
                          </Show>
                        </th>
                      )}
                    </For>
                    <td class="gr-acts" />
                  </tr>
                </thead>
                <For each={groups()}>
                  {(group) => (
                    <tbody>
                      <Show when={props.rowGroup}>
                        <tr class="gr-grp" data-group={group.key}>
                          <th scope="rowgroup" colSpan={span()}>
                            <span class="gr-state">
                              <span class="gr-dot" data-tone={group.tone} />
                              <b>{group.label}</b>
                              <span class="gr-gmeta">{groupLine(group, false)}</span>
                            </span>
                          </th>
                        </tr>
                      </Show>
                      <For each={group.rows}>
                        {(record) => (
                          <tr
                            data-record={record.id}
                            class={cls((props.selectedRecordId === record.id || !!bulk()?.selectedIds.has(record.id)) && "is-sel")}
                            aria-current={props.selectedRecordId === record.id ? "true" : undefined}
                            onClick={(event) => rowClick(event, record)}
                          >
                            <Show when={bulk()}>
                              <td class="gr-cbc">
                                <input
                                  type="checkbox"
                                  class="gr-cb"
                                  aria-label={title(record)}
                                  checked={bulk()?.selectedIds.has(record.id) ?? false}
                                  onChange={(event) => bulk()?.onToggleRecord(record.id, event.currentTarget.checked)}
                                />
                              </td>
                            </Show>
                            <For each={shown()}>
                              {(entry) => (
                                <td class={cls(entry.numeric && "gr-num", entry.field.id === titleField()?.id && "gr-tcell")}>
                                  {(() => {
                                    const each = cellOf(record, entry);
                                    switch (each.kind) {
                                      case "empty":
                                        return <span class="gr-muted">–</span>;
                                      case "title":
                                        return (
                                          <a class="gr-title" href={props.recordHref(record)} onClick={(event) => follow(event, record)}>
                                            {each.text}
                                          </a>
                                        );
                                      case "text":
                                        return (
                                          <span class={cls(each.mono && "gr-mono", each.muted && "gr-muted", each.overdue && "gr-overdue")}>
                                            {each.text}
                                          </span>
                                        );
                                      case "state":
                                        return (
                                          <span class="gr-state" data-tone={each.tone}>
                                            <span class="gr-dot" data-tone={each.tone} />
                                            {each.label}
                                          </span>
                                        );
                                      case "person":
                                      case "face":
                                        // a person reads by the first name beside the face, a customer by the whole name
                                        return (
                                          <span class="gr-inl" title={each.kind === "person" ? each.name : undefined}>
                                            <span class="gr-av22">
                                              <Avatar name={each.name} decorative />
                                            </span>
                                            {each.kind === "person" ? each.short : each.name}
                                          </span>
                                        );
                                      case "list":
                                        return (
                                          <span class="gr-inl">
                                            {each.text}
                                            <Show when={each.rest > 0}>
                                              <span class="gr-badge">+{each.rest}</span>
                                            </Show>
                                          </span>
                                        );
                                      default:
                                        return (
                                          <RecordCell
                                            field={entry.field}
                                            value={record.data[entry.field.id]}
                                            record={record}
                                            allFields={props.fields}
                                            baseId={props.baseId}
                                            fieldsByTable={props.fieldsByTable}
                                            relationLabels={props.relationLabels}
                                            dateConfig={props.dateConfig}
                                            format={formatOf(entry.column, entry.field)}
                                            now={now()}
                                          />
                                        );
                                    }
                                  })()}
                                </td>
                              )}
                            </For>
                            <td class="gr-acts">
                              {/* the sign of the way in while the row is pointed at; the row opens on a click, the keyboard from its title */}
                              <span class="gr-go" aria-hidden="true">
                                <Icon name="arrow-right" />
                              </span>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  )}
                </For>
                <Show when={props.more}>
                  {(more) => (
                    <tbody>
                      <tr class="gr-more">
                        <td colSpan={span()}>
                          <button
                            type="button"
                            class="gr-morebtn"
                            aria-busy={more().busy ? "true" : undefined}
                            onClick={() => more().onLoad()}
                          >
                            <Icon name="chevron-down" />
                            {more().label}
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  )}
                </Show>
              </table>
              {/* the phone: two lines a record, the face of its customer, who works on it and the amount at the end */}
              <ul class="gr-plist" aria-label={props.label}>
                <For each={groups()}>
                  {(group) => (
                    <>
                      <Show when={props.rowGroup}>
                        <li class="gr-pgrp" data-group={group.key}>
                          <span class="gr-state">
                            <span class="gr-dot" data-tone={group.tone} />
                            <b>{group.label}</b>
                            <span class="gr-gmeta">{groupLine(group, true)}</span>
                          </span>
                        </li>
                      </Show>
                      <For each={group.rows}>
                        {(record) => {
                          const row = createMemo(() => phoneRow(record));
                          return (
                            <li class={cls(props.selectedRecordId === record.id && "is-sel")}>
                              <a
                                class="gr-r"
                                href={props.recordHref(record)}
                                aria-current={props.selectedRecordId === record.id ? "true" : undefined}
                                onClick={(event) => follow(event, record)}
                              >
                                <span class="gr-av32">
                                  <Avatar name={row().face || title(record)} decorative />
                                </span>
                                <span class="gr-main">
                                  <span class="gr-nm">{title(record)}</span>
                                  <span class="gr-meta">
                                    {row().meta}
                                    <Show when={row().due}>
                                      {(due) => (
                                        <>
                                          {row().meta ? " · " : ""}
                                          <span class={cls(due().overdue && "gr-overdue")}>{due().text}</span>
                                        </>
                                      )}
                                    </Show>
                                  </span>
                                </span>
                                <span class="gr-end">
                                  <Show when={row().person}>
                                    {(person) => (
                                      <span class="gr-av18">
                                        <Avatar name={person()} />
                                      </span>
                                    )}
                                  </Show>
                                  <Show when={row().amount}>
                                    <span class="gr-amt">{row().amount}</span>
                                  </Show>
                                </span>
                              </a>
                            </li>
                          );
                        }}
                      </For>
                    </>
                  )}
                </For>
                <Show when={props.more}>
                  {(more) => (
                    <li class="gr-pmore">
                      <button type="button" class="gr-morebtn" aria-busy={more().busy ? "true" : undefined} onClick={() => more().onLoad()}>
                        <Icon name="chevron-down" />
                        {more().label}
                      </button>
                    </li>
                  )}
                </Show>
              </ul>
            </div>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
