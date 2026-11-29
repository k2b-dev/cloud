import { useLocale } from "@k2b/ui";
import { Avatar, Button, Empty, Icon, type MarkProps } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { PublicField as Field } from "../../../api/public-dto";
import { FieldValue } from "../table/FieldValue";
import { formatFieldValueText } from "../table/field-value-format";
import { formatCell } from "../table/format-cell";
import { queryMessages } from "./messages";
import {
  isNumericColumn,
  isOverdueColumn,
  isWhole,
  type QueryResult,
  type ResultColumn,
  recordsBehind,
  shareColumn,
  shareOfRow,
  sortOf,
  sourceLine,
  totalsOf,
} from "./query-result-model";

export type { QueryResult } from "./query-result-model";

type ResultRow = QueryResult["rows"][number] & { key: string; total?: true };

/**
 * A value without a field, such as an aggregate: a number in the reader's language (12.400,5), the rest as it came. A
 * number written as text counts as one only in a numeric column, so a code such as "00123" stays as it is.
 */
const plain = (value: unknown, locale: string, numeric = false): string => {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "number") return value.toLocaleString(locale, { maximumFractionDigits: 2 });
  if (numeric && typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value))
    return Number(value).toLocaleString(locale, { maximumFractionDigits: 2 });
  // a group key by month or day reads in the reader's calendar ("Jan. 2026", "14.11.2026"), not as ISO
  if (typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value))
    return new Intl.DateTimeFormat(locale, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`));
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map((each) => plain(each, locale, numeric)).join(", ");
  return JSON.stringify(value);
};

const isEmpty = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** "vor 12 s", "vor 3 Min.": how old a result is, in the reader's words; under ten seconds it is "gerade eben". */
const ageWords = (ms: number, locale: string) => {
  const { t } = queryMessages.resolve([locale]);
  const seconds = Math.round(ms / 1000);
  if (seconds < 10) return t.justNow;
  const words = new Intl.RelativeTimeFormat(locale, { style: "narrow", numeric: "always" });
  if (seconds < 60) return words.format(-seconds, "second");
  if (seconds < 3600) return words.format(-Math.floor(seconds / 60), "minute");
  return words.format(-Math.floor(seconds / 3600), "hour");
};

/**
 * The result of a query (mockup `cloud-dev/w4-grids-rest` v3, section `p-query`; styles in `styles/query.port.css`):
 * the source in one calm mono line, then what came in words ("4 Gruppen · aus 22 Datensätzen · vor 12 s") and the
 * order its source asks for; under it the rows. A grouped result that is whole on the page has exactly one data
 * figure, the share of each group in what it adds up (unassigned in grey), and a total row; a count of late things
 * reads red above zero. On the phone each row has two lines with its figure on the right and its share under it.
 * Pages of 100 move with Previous and Next under the rows.
 */
export default function QueryResults(props: {
  result: QueryResult;
  /** The source the result came from: one line in the toolbar, and the order its `sort` names. */
  source: string;
  /** The mark that leads each row of records: the source table's. */
  mark: MarkProps;
  baseId: string;
  fieldsByTable: Record<string, Field[]>;
  loading?: boolean;
  /** The editor is open over the result: the line says this result stays until the edited query runs, the rows fade. */
  stale?: boolean;
  /** When the result came (ms); left out for the result the server rendered, which counts from the page's start. */
  ranAt?: number | null;
  canGoBack?: boolean;
  /** Back goes to the first page (not one page back) when the history of pages is gone, such as after a reload. */
  backToFirst?: boolean;
  onPrevious?: () => void;
  onNext?: (cursor: string) => void;
}) {
  const locale = useLocale();
  const t = () => queryMessages.resolve([locale()]).t;
  // the server and the first render say "gerade eben"; the age counts once the page is alive
  const [now, setNow] = createSignal<number | null>(null);
  let mountedAt = 0;
  onMount(() => {
    mountedAt = Date.now();
    setNow(mountedAt);
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    onCleanup(() => window.clearInterval(timer));
  });
  const age = () => {
    const current = now();
    return current === null ? t().justNow : ageWords(current - (props.ranAt ?? mountedAt), locale());
  };

  const allFields = createMemo(
    () => new Map(Object.values(props.fieldsByTable).flatMap((fields) => fields.map((field) => [field.id, field]))),
  );
  /** The field of a column: its own, or the one an aggregate adds up (sum of an amount is an amount). */
  const fieldOf = (column: ResultColumn): Field | null => {
    if (!column.fieldId) return null;
    const field = column.tableId
      ? props.fieldsByTable[column.tableId]?.find((each) => each.id === column.fieldId)
      : allFields().get(column.fieldId);
    return field && !field.deletedAt ? field : null;
  };
  const numeric = (column: ResultColumn) => isNumericColumn(column, column.aggregate ? undefined : fieldOf(column)?.type);
  const isPerson = (column: ResultColumn) => column.type === "principal";
  const share = createMemo(() => shareColumn(props.result));
  const totals = createMemo(() => totalsOf(props.result));
  const rows = createMemo<ResultRow[]>(() =>
    props.result.rows.map((row, index) => ({ ...row, key: row.recordId ? `${row.recordId}:${index}` : `row-${index}` })),
  );
  const totalRow = createMemo<ResultRow | null>(() => (totals() ? { key: "total", values: totals() ?? {}, total: true } : null));
  const first = () => props.result.columns[0];
  const unassigned = (row: ResultRow) => !row.total && props.result.mode === "groups" && !!first() && isEmpty(row.values[first()!.key]);

  /** A value as text: a field's value as the table shows it, an aggregate of an amount as an amount. */
  const text = (row: ResultRow, column: ResultColumn): string => {
    const value = row.values[column.key];
    const field = fieldOf(column);
    if (column.aggregate) {
      if (column.aggregate !== "count" && field && (field.type === "number" || field.type === "percent")) {
        const amount = formatCell(value, field.type, field.config as Record<string, unknown>, undefined, undefined, locale());
        if (amount) return amount;
      }
      return plain(value, locale(), true);
    }
    if (isEmpty(value) && props.result.mode === "groups")
      return isPerson(column) || field?.type === "principal" ? t().unassigned : t().noValue;
    return field
      ? formatFieldValueText({ field, value, fieldsByTable: props.fieldsByTable, locale: locale() })
      : plain(value, locale(), numeric(column));
  };
  /** The name of a person in a group key ("Jonas Kern"); none for an empty key or several people. */
  const personOf = (row: ResultRow) => {
    const column = first();
    const value = column && isPerson(column) ? row.values[column.key] : undefined;
    const name =
      Array.isArray(value) && value.length === 1 && typeof value[0] === "string" ? value[0] : typeof value === "string" ? value : "";
    return name || undefined;
  };
  const records = () => props.result.mode === "rows";
  const late = (row: ResultRow, column: ResultColumn) => isOverdueColumn(column) && (Number(row.values[column.key]) || 0) > 0;
  const percent = (part: number) => part.toLocaleString(locale(), { style: "percent", maximumFractionDigits: 0 });

  /** What leads a row: a face, the grey "?" of no one, or the source table's mark for a row of records. */
  const lead = (row: ResultRow, size: "s22" | "s32") => {
    const person = personOf(row);
    if (person)
      return (
        <span class={`gq-av gq-${size}`}>
          <Avatar name={person} decorative />
        </span>
      );
    if (unassigned(row) && first() && isPerson(first()!))
      return (
        <span class={`gq-ghost gq-${size}`} aria-hidden="true">
          ?
        </span>
      );
    if (records())
      return (
        <span class="gq-mark" style={{ "--c": props.mark.color }}>
          <Icon name={props.mark.icon} />
        </span>
      );
    return null;
  };
  const firstCell = (row: ResultRow): JSX.Element => {
    const column = first()!;
    if (row.total) return <b class="gq-strong">{t().total}</b>;
    return (
      <span class="gq-inl">
        {lead(row, "s22")}
        {unassigned(row) ? <span class="gq-tiny">{text(row, column)}</span> : <span class="gq-name">{text(row, column)}</span>}
      </span>
    );
  };
  const valueCell = (row: ResultRow, column: ResultColumn): JSX.Element => {
    if (row.total) return column.key in row.values ? <b>{text(row, column)}</b> : "";
    if (late(row, column)) return <span class="gq-late">{text(row, column)}</span>;
    const field = fieldOf(column);
    if (field && !column.aggregate && records())
      return (
        <FieldValue
          field={field}
          value={row.values[column.key]}
          baseId={props.baseId}
          fieldsByTable={props.fieldsByTable}
          mode="table"
          relationValueMode={field.type === "relation" ? "labels" : "ids"}
        />
      );
    return text(row, column);
  };
  const meter = (row: ResultRow, current: { column: ResultColumn; total: number }) => {
    const part = shareOfRow(row, current);
    return (
      <div class="gq-meter" role="img" aria-label={t().shareLabel({ share: percent(part), label: current.column.label })}>
        <i classList={{ "gq-none": unassigned(row) }} style={{ width: `${Math.round(part * 1000) / 10}%` }} />
      </div>
    );
  };

  /** The columns as the table draws them: the share stands right before what it shares. */
  type Drawn = { kind: "value"; column: ResultColumn; index: number } | { kind: "share"; column: ResultColumn };
  const drawn = createMemo((): Drawn[] => {
    const current = share();
    return props.result.columns.flatMap((column, index): Drawn[] =>
      current?.column.key === column.key
        ? [
            { kind: "share", column },
            { kind: "value", column, index },
          ]
        : [{ kind: "value", column, index }],
    );
  });
  const order = createMemo(() => {
    const found = sortOf(props.source, props.result.columns);
    const column = found && props.result.columns.find((each) => each.key === found.key);
    return found && column ? { key: found.key, label: column.label, descending: found.direction === "descending" } : null;
  });

  const returned = () => props.result.page?.returned ?? props.result.rows.length;
  /** What came, first: "4 Gruppen" with its number strong when all of it is here, else the rows of this page. */
  const lead1 = (): JSX.Element => {
    const result = props.result;
    const count = returned();
    if (count === 0) return t().noRows;
    if (isWhole(result))
      return (
        <>
          <b>{count.toLocaleString(locale())}</b> {result.mode === "groups" ? t().groupWord({ count }) : t().rowWord({ count })}
        </>
      );
    if (result.truncated && !result.page?.nextCursor) return t().showingFirstRows({ count: result.rows.length });
    const start = result.page?.start ?? 0;
    return t().rowRange({ start: start + 1, end: start + count });
  };
  const behind = () => recordsBehind(props.result);
  const next = () => props.result.page?.nextCursor ?? null;

  /** A row on the phone: its name, two of its values in words, the share under them and its figure on the right. */
  const phoneRow = (row: ResultRow) => {
    const [head, ...rest] = props.result.columns;
    const current = share();
    const figure = current?.column ?? rest.findLast((column) => numeric(column));
    const said = (column: ResultColumn): JSX.Element | null => {
      const value = text(row, column);
      if (!column.aggregate) return value === "" ? null : value;
      if (isOverdueColumn(column))
        return late(row, column) ? <span class="gq-late">{`${value} ${column.label.toLowerCase()}`}</span> : null;
      return `${value} ${column.label}`;
    };
    const meta = rest
      .filter((column) => column !== figure)
      .map(said)
      .filter((each): each is JSX.Element => each !== null)
      .slice(0, 2);
    return (
      <li class="gq-r">
        {lead(row, "s32")}
        <div class="gq-main">
          <span class="gq-nm" classList={{ "gq-off": unassigned(row) }}>
            {head ? text(row, head) : "–"}
          </span>
          <Show when={meta.length > 0}>
            <span class="gq-meta">{meta.flatMap((each, index) => (index === 0 ? [each] : [" · ", each]))}</span>
          </Show>
          <Show when={current && !unassigned(row) ? current : undefined}>{(on) => meter(row, on())}</Show>
        </div>
        <Show when={figure}>{(column) => <span class="gq-amt">{text(row, column())}</span>}</Show>
      </li>
    );
  };

  return (
    <>
      {/* the source in one calm line, what came and how fresh, and the order the source asks for */}
      <div class="gq-tool">
        <Show
          when={!props.stale}
          fallback={<span class="gq-count gq-muted">{props.loading ? t().runningQuery : t().staleResult({ ago: age() })}</span>}
        >
          <span class="gq-src" title={props.source}>
            <Icon name="code" />
            <code>{sourceLine(props.source)}</code>
          </span>
          <span class="gq-stat">
            <span class="gq-count" aria-live="polite">
              <Show when={!props.loading} fallback={t().runningQuery}>
                {lead1()}
                <Show when={behind()}>
                  {(count) => (
                    <span class="gq-from"> · {t().fromRecords({ count: count(), formatted: count().toLocaleString(locale()) })}</span>
                  )}
                </Show>
                {` · ${age()}`}
              </Show>
            </span>
            <Show when={order()}>
              {(current) => (
                <>
                  <span class="gq-tsep" />
                  <span class="gq-order" title={t().sortedBy(current())}>
                    <Icon name="arrows-sort" />
                    {`${current().label} ${current().descending ? "↓" : "↑"}`}
                  </span>
                </>
              )}
            </Show>
          </span>
        </Show>
      </div>
      <Show when={rows().length > 0} fallback={<Empty icon="table-off" text={t().noMatchingRows} />}>
        <div class="gq-result" classList={{ "gq-faded": props.stale }}>
          <table class="gq-tbl" aria-label={t().queryResults}>
            <thead>
              <tr>
                <For each={drawn()}>
                  {(column) =>
                    column.kind === "share" ? (
                      <th scope="col" class="gq-share">
                        {t().shareOf({ label: column.column.label })}
                      </th>
                    ) : (
                      <th
                        scope="col"
                        classList={{
                          "gq-num": column.index > 0 && numeric(column.column),
                          "gq-sorted": order()?.key === column.column.key,
                        }}
                        aria-sort={order()?.key === column.column.key ? (order()?.descending ? "descending" : "ascending") : undefined}
                      >
                        {column.column.label}
                        <Show when={order()?.key === column.column.key}>
                          <Icon name={order()?.descending ? "arrow-down" : "arrow-up"} />
                        </Show>
                      </th>
                    )
                  }
                </For>
              </tr>
            </thead>
            <tbody>
              <For each={totalRow() ? [...rows(), totalRow()!] : rows()}>
                {(row) => (
                  <tr classList={{ "gq-sum": row.total }}>
                    <For each={drawn()}>
                      {(column) =>
                        column.kind === "share" ? (
                          <td>{row.total || !share() ? "" : meter(row, share()!)}</td>
                        ) : column.index === 0 ? (
                          <td>{firstCell(row)}</td>
                        ) : (
                          <td
                            classList={{
                              "gq-num": numeric(column.column),
                              "gq-muted": !row.total && isOverdueColumn(column.column) && !late(row, column.column),
                            }}
                          >
                            {valueCell(row, column.column)}
                          </td>
                        )
                      }
                    </For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
          {/* the phone reads the rows as two lines each; the same rows, so a reload shows the same on both */}
          <ul class="gq-rows" aria-label={t().queryResults}>
            <For each={rows()}>{phoneRow}</For>
          </ul>
          {/* the pages under the rows: beside a long source line they would fold into its "…" */}
          <Show when={props.canGoBack || next()}>
            <div class="gq-pages">
              <Button icon="chevron-left" disabled={!props.canGoBack} busy={props.loading} onClick={() => props.onPrevious?.()}>
                {props.backToFirst ? t().firstPage : t().previous}
              </Button>
              <Button
                icon="chevron-right"
                disabled={!next()}
                busy={props.loading}
                onClick={() => {
                  const cursor = next();
                  if (cursor) props.onNext?.(cursor);
                }}
              >
                {t().next}
              </Button>
            </div>
          </Show>
        </div>
      </Show>
    </>
  );
}
