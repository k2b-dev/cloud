import { isComposingKey } from "@k2b/stdlib/browser";
import { Select } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import type { V2Words } from "../messages";

/** A column of the list editor: what its cells hold and how they read and write. */
export type GridColumn = {
  id: string;
  name: string;
  /** Numbers stand right aligned. */
  number?: boolean;
  options?: string[];
  /** Computed: read only, on its quiet tint, with a lock in its head. */
  computed?: boolean;
  required?: boolean;
  /** The cell's value as the page writes it ("84,0336 €"). */
  show: (row: number) => string;
  /** Takes what a person typed when they leave the cell; returns false when it is no value of this column. */
  set?: (row: number, text: string) => boolean;
  /** Hears every keystroke before the cell is left, so typing counts as an unsaved change at once. */
  type?: (row: number, text: string) => void;
};

export type ListEditorProps = {
  t: V2Words;
  label: string;
  columns: GridColumn[];
  rows: number;
  /** Cells that miss a required value or hold no value of their column, as `row:column`. */
  errors: ReadonlySet<string>;
  /** The sentence under the grid that names the first problem. */
  error?: string;
  onAdd: () => void;
  onRemove: (row: number) => void;
  /** The phone's list: each row's name and amount, and its quiet line ("2,500 × 84,0336 € · 19 %"). */
  phone: (row: number) => { name: string; amount: string; meta: string };
  onOpenRow: (row: number) => void;
  /** Shows the rows without editing them: a reader's or a finalised record's list. */
  readOnly?: boolean;
};

/**
 * The list editor of a record (mockup part 5 A, approved: "kompaktes Raster 32 px ohne Box je Zelle"): a grid like a
 * table, rows 32 px, cells without boxes of their own; a cell shows an edge only under the pointer and a ring in the
 * focus. Numbers stand right, computed columns on a quiet tint; a problem is a red ring at its cell and one sentence
 * under the grid; "+ Zeile" is the grid's last row. Up and down move between the rows of a column; Enter in the last
 * row adds one. On the phone the rows are a list of two lines that open a row to edit (part 5, phone). A drawing
 * placed inside the record's `Canvas`.
 */
export default function ListEditor(props: ListEditorProps) {
  let grid: HTMLTableElement | undefined;
  const focusCell = (row: number, column: number) =>
    grid?.querySelector<HTMLInputElement>(`input[data-row="${row}"][data-column="${column}"]`)?.focus();
  const key = (event: KeyboardEvent, row: number, column: number) => {
    if (isComposingKey(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = row + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0 || next >= props.rows) return;
      event.preventDefault();
      focusCell(next, column);
    }
    if (event.key === "Enter" && row === props.rows - 1) {
      event.preventDefault();
      props.onAdd();
      queueMicrotask(() => focusCell(row + 1, 0));
    }
  };
  const indexes = () => Array.from({ length: props.rows }, (_, index) => index);
  return (
    <>
      <table data-port="" class="gv-grid" ref={grid} aria-label={props.label}>
        <thead>
          <tr>
            <th class="gv-pos">
              <span class="gv-sr">#</span>
            </th>
            <For each={props.columns}>
              {(column) => (
                <th scope="col" class={column.number ? "gv-num" : undefined}>
                  {column.name}
                  <Show when={column.computed}>
                    {" "}
                    <i class="ti ti-lock gv-glock" aria-hidden="true" />
                  </Show>
                </th>
              )}
            </For>
            <th class="gv-x">
              <span class="gv-sr">{props.t.removeRow({ row: "" })}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <For each={indexes()}>
            {(row) => (
              <tr>
                <td class="gv-pos">{row + 1}</td>
                <For each={props.columns}>
                  {(column, columnIndex) => (
                    <td
                      class={column.number ? "gv-num" : undefined}
                      data-cell={`${row}:${column.id}`}
                      data-ro={column.computed ? "" : undefined}
                      data-err={props.errors.has(`${row}:${column.id}`) ? "" : undefined}
                    >
                      <Show when={!column.computed && !props.readOnly} fallback={column.show(row)}>
                        <Show
                          when={column.options}
                          fallback={
                            <input
                              class="gv-cell"
                              data-row={row}
                              data-column={columnIndex()}
                              aria-label={`${column.name}, ${props.t.rowNumber({ row: row + 1 })}`}
                              aria-invalid={props.errors.has(`${row}:${column.id}`) ? "true" : undefined}
                              placeholder={column.required ? column.name : undefined}
                              value={column.show(row)}
                              inputMode={column.number ? "decimal" : undefined}
                              onInput={(event) => column.type?.(row, event.currentTarget.value)}
                              onChange={(event) => {
                                column.set?.(row, event.currentTarget.value);
                                // the cell writes its value as the page does, also when it was no value of its column
                                event.currentTarget.value = column.show(row);
                              }}
                              onKeyDown={(event) => key(event, row, columnIndex())}
                            />
                          }
                        >
                          {(options) => (
                            <Select
                              label={`${column.name}, ${props.t.rowNumber({ row: row + 1 })}`}
                              options={[{ value: "", label: "–" }, ...options()]}
                              value={column.show(row)}
                              onChange={(choice) => column.set?.(row, choice)}
                            />
                          )}
                        </Show>
                      </Show>
                    </td>
                  )}
                </For>
                <td class="gv-x">
                  <Show when={!props.readOnly}>
                    <button
                      type="button"
                      class="gv-rm"
                      aria-label={props.t.removeRow({ row: String(row + 1) })}
                      onClick={() => props.onRemove(row)}
                    >
                      <i class="ti ti-x" aria-hidden="true" />
                    </button>
                  </Show>
                </td>
              </tr>
            )}
          </For>
          <Show when={!props.readOnly}>
            <tr class="gv-add">
              <td class="gv-pos" />
              <td colSpan={props.columns.length + 1}>
                <button type="button" class="gv-add-btn" onClick={() => props.onAdd()}>
                  <i class="ti ti-plus" aria-hidden="true" /> {props.t.row}
                </button>
              </td>
            </tr>
          </Show>
        </tbody>
      </table>
      {/* the phone: each row two lines, a press opens it to edit */}
      <ul data-port="" class="gv-plst" aria-label={props.label}>
        <For each={indexes()}>
          {(row) => (
            <li>
              <button
                type="button"
                class="gv-pr"
                disabled={props.readOnly}
                data-err={props.columns.some((column) => props.errors.has(`${row}:${column.id}`)) ? "" : undefined}
                onClick={() => props.onOpenRow(row)}
              >
                <span class="gv-pr-top">
                  <span title={props.phone(row).name}>{props.phone(row).name || props.t.rowNumber({ row: row + 1 })}</span>
                  <b>{props.phone(row).amount}</b>
                </span>
                <span class="gv-pm">{props.phone(row).meta}</span>
              </button>
            </li>
          )}
        </For>
        <li hidden={props.readOnly}>
          <button type="button" class="gv-padd" onClick={() => props.onAdd()}>
            <i class="ti ti-plus" aria-hidden="true" /> {props.t.row}
          </button>
        </li>
      </ul>
      <Show when={props.error}>
        <p class="gv-perr" role="alert">
          <i class="ti ti-alert-circle" aria-hidden="true" />
          {props.error}
        </p>
      </Show>
    </>
  );
}
