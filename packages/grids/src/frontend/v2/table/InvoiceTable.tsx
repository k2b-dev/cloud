import { For, type JSX, Show } from "solid-js";
import type { Invoice } from "../_fixtures/rechnungen";
import type { V2Words } from "../messages";
import type { InvoiceGroup } from "./data";

export type InvoiceTableProps = {
  t: V2Words;
  locale: string;
  /** The names of the table's fields that are its columns, by field id. */
  names: Record<"nr" | "kunde" | "datum" | "netto" | "ust" | "brutto" | "offen", string>;
  rows: Invoice[];
  groups: InvoiceGroup[];
  grouped: "zustand" | "kunde" | undefined;
  /** The column the rows are ordered by now. */
  sorted: string;
  descending: boolean;
  selected: ReadonlySet<string>;
  onSelect: (id: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  recordHref: (id: string) => string;
  /** The deeds at the end of a row (a v2 `Menu`, made by the screen). */
  actions: (row: Invoice) => JSX.Element;
  /** The last row: "N weitere" (a v2 control made by the screen), while more rows match. */
  more?: JSX.Element;
};

const COLUMNS = ["nr", "kunde", "datum", "zustand", "netto", "ust", "brutto", "offen"] as const;

/**
 * The records of a table view, ported from cloud-dev/grids-v2-neu v19 (part 1, `.tbl.tight`): a box to select, the
 * number with its lock, the customer with their face, the date, the state as a dot and a word, the amounts right
 * aligned, and the row's deeds at the end under the pointer. Group rows carry the group's count and sums. On the phone
 * each row becomes two lines with the amount at the end (part 1, phone). A drawing placed inside the screen's
 * `Canvas`.
 */
export default function InvoiceTable(props: InvoiceTableProps) {
  const money = (cents: number | undefined) =>
    cents === undefined ? "–" : new Intl.NumberFormat(props.locale, { style: "currency", currency: "EUR" }).format(cents / 100);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(props.locale, { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(
      new Date(`${iso}T00:00:00Z`),
    );
  const groupOf = (row: Invoice) =>
    props.grouped === "zustand" ? (row.state === "draft" ? "entwurf" : "final") : props.grouped === "kunde" ? row.customer.id : "";
  const title = (row: Invoice) => row.number ?? `${row.customer.name} · ${day(row.date)}`;
  const allSelected = () => props.rows.length > 0 && props.rows.every((row) => props.selected.has(row.id));
  const head = (column: (typeof COLUMNS)[number]) => (column === "zustand" ? props.t.state : props.names[column]);
  const sortedColumn = () =>
    props.sorted === "datum" ? "datum" : props.sorted === "nr" ? "nr" : props.sorted === "kunde" ? "kunde" : "brutto";

  const GroupRow = (group: InvoiceGroup) => (
    <tr class="gv-grp">
      <td colSpan={10}>
        <span class="gv-state">
          <Show
            when={group.customer}
            fallback={
              <>
                <span class="gv-dot" data-ok={group.state === "final" ? "" : undefined} />
                <b>{group.state === "entwurf" ? props.t.stateDraft : props.t.stateFinal}</b>
              </>
            }
          >
            {(customer) => (
              <>
                <span class="gv-av gv-s22" style={{ "--h": customer().color }} aria-hidden="true">
                  {customer().initials}
                </span>
                <b>{customer().name}</b>
              </>
            )}
          </Show>
          <span class="gv-grp-sums">
            {group.count.toLocaleString(props.locale)}
            {group.state === "entwurf"
              ? ` · ${props.names.netto} ${money(group.net)}`
              : ` · ${props.names.brutto} ${money(group.gross)} · ${props.names.offen} ${money(group.open)}`}
          </span>
        </span>
      </td>
    </tr>
  );

  return (
    <table class="gv-tbl">
      <thead>
        <tr>
          <th class="gv-w1">
            <input
              type="checkbox"
              class="gv-cb"
              aria-label={props.t.selectAll}
              checked={allSelected()}
              onChange={(event) => props.onSelectAll(event.currentTarget.checked)}
            />
          </th>
          <For each={COLUMNS}>
            {(column) => (
              <th
                scope="col"
                class={["netto", "ust", "brutto", "offen"].includes(column) ? "gv-num" : undefined}
                data-sorted={sortedColumn() === column ? "" : undefined}
                aria-sort={sortedColumn() === column ? (props.descending ? "descending" : "ascending") : undefined}
              >
                {head(column)}
                <Show when={sortedColumn() === column}>
                  <i class={`ti ti-arrow-${props.descending ? "down" : "up"}`} aria-hidden="true" />
                </Show>
              </th>
            )}
          </For>
          <th class="gv-w1 gv-acts-h">
            <span class="gv-sr">{props.t.open}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <For each={props.rows}>
          {(row, index) => {
            const group = () =>
              props.grouped && (index() === 0 || groupOf(props.rows[index() - 1]!) !== groupOf(row))
                ? props.groups.find((entry) => entry.key === groupOf(row))
                : undefined;
            const final = row.state !== "draft";
            return (
              <>
                <Show when={group()}>{(entry) => GroupRow(entry())}</Show>
                <tr data-selected={props.selected.has(row.id) ? "" : undefined} data-draft={final ? undefined : ""}>
                  <td>
                    <input
                      type="checkbox"
                      class="gv-cb"
                      aria-label={props.t.selectRow({ name: title(row) })}
                      checked={props.selected.has(row.id)}
                      onChange={(event) => props.onSelect(row.id, event.currentTarget.checked)}
                    />
                  </td>
                  <td class={row.number ? "gv-mono" : "gv-muted"}>
                    <Show when={row.number} fallback="–">
                      <i class="ti ti-lock gv-lock" aria-hidden="true" /> {row.number}
                    </Show>
                  </td>
                  <td class="gv-c-kunde">
                    <a class="gv-cust" href={props.recordHref(row.id)}>
                      <span class="gv-av gv-s22" style={{ "--h": row.customer.color }} aria-hidden="true">
                        {row.customer.initials}
                      </span>
                      <span class="gv-cust-main">
                        <span class="gv-cust-nm">{row.customer.name}</span>
                        {/* the phone's second line: the number with its lock and the day */}
                        <span class="gv-pmeta">
                          <Show when={row.number}>
                            <i class="ti ti-lock gv-lock" aria-hidden="true" /> {row.number} ·{" "}
                          </Show>
                          {day(row.date)}
                        </span>
                      </span>
                      <span class="gv-pamt">{money(final ? row.gross : row.net)}</span>
                    </a>
                  </td>
                  <td>{day(row.date)}</td>
                  <td>
                    <Show
                      when={row.state === "draft"}
                      fallback={
                        <span class="gv-state" data-final="" data-void={row.state === "reversed" ? "" : undefined}>
                          <Show
                            when={row.state === "reversed"}
                            fallback={row.state === "reversal" ? props.t.reversalOf({ number: row.link ?? "" }) : props.t.stateFinal}
                          >
                            <b>{props.t.reversed}</b> <span class="gv-tiny">{props.t.reversedBy({ number: row.link ?? "" })}</span>
                          </Show>
                        </span>
                      }
                    >
                      <span class="gv-state">
                        <span class="gv-dot" />
                        {props.t.stateDraft}
                      </span>
                    </Show>
                  </td>
                  <td class="gv-num" data-muted={row.state === "reversed" ? "" : undefined}>
                    {money(row.net)}
                  </td>
                  <td class="gv-num" data-muted={row.vat === undefined || row.state === "reversed" ? "" : undefined}>
                    {money(row.vat)}
                  </td>
                  <td class="gv-num" data-muted={row.gross === undefined || row.state === "reversed" ? "" : undefined}>
                    {money(row.gross)}
                  </td>
                  <td class="gv-num" data-muted={!row.open ? "" : undefined}>
                    {money(row.open)}
                  </td>
                  <td>
                    <span class="gv-acts">{props.actions(row)}</span>
                  </td>
                </tr>
              </>
            );
          }}
        </For>
        <Show when={props.more}>
          <tr class="gv-more">
            <td />
            <td colSpan={9}>{props.more}</td>
          </tr>
        </Show>
      </tbody>
    </table>
  );
}
