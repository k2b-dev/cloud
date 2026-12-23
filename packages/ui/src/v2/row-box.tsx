import { isComposingKey } from "@k2b/stdlib/browser";
import { createUniqueId, For, type JSX, Show } from "solid-js";
import { announce } from "./announce";
import { Button } from "./button";
import { FieldContext } from "./controls";
import { Icon } from "./icon";
import { Menu, type MenuEntry } from "./menu";
import { useRowBoxMessages } from "./row-box-messages";
import { Empty } from "./states";
import { tipText } from "./tips";
import { useToast } from "./toast";

/** How a cell stands now: filled by the assistant, missing, wrong, or locked. It colours the cell, never the box. */
export type RowBoxState = "ai" | "missing" | "error" | "locked";

export type RowBoxColumn<T extends object> = {
  /**
   * The column's name: its head over the rows, the label in the cell where the rows stack, and, with the row's name,
   * the name of the cell's control ("Menge, Position 2").
   */
  label: string;
  /**
   * The least width of the column in px, the room its longest value needs (an amount of eight figures about 120): 140
   * for the first column, which takes the rest of the width, and 80 for the others. Where the rows stand as a table a
   * column grows with its content; below the sum of all of them the rows stack in floors, which share their width in
   * these proportions (see `RowBox`).
   */
  width?: number;
  /** Numbers and amounts: written at the end of the cell, with tabular figures. */
  align?: "end";
  /**
   * What a row's cell holds: a v2 `Input` or `Select`, which takes the cell's name, its problem and `required` from
   * the cell, so it needs no `Field`, or text where `text` is set. `index` is the row's place now.
   */
  cell: (row: T, index: () => number) => JSX.Element;
  /** The cell shows text and holds no control: a sum, a computed or a locked value. */
  text?: boolean;
  /**
   * The cell's value follows from the row's other cells, such as a net amount beside quantity, price and gross: where
   * the stacked rows are too narrow for all fields, they leave it out, never a field a person writes.
   */
  derived?: boolean;
  /** The cell's control must not stay empty; assistive technology hears it. */
  required?: boolean;
  /** How the row's cell stands now; `error` also marks its control invalid. */
  state?: (row: T) => RowBoxState | undefined;
  /**
   * What is the matter with the row's cell, in a sentence of its own, such as "Der Preis „58,OO“ ist keine Zahl.":
   * shown under the row's box while the cell is an `error`, only heard while it is `missing` (its tint shows it), and
   * the description of the cell's control in both.
   */
  problem?: (row: T) => string | undefined;
};

export type RowBoxProps<T extends object> = {
  /** The editor's name, such as "Positionen"; it names the group of rows. */
  label: string;
  /** The fields of a row, the first one the long text; at least one. */
  columns: readonly RowBoxColumn<T>[];
  /** The rows, as the app holds them. Keep each row's object while it changes (a store does), so its controls stay. */
  rows: readonly T[];
  /**
   * What one row is, in one word, such as "Position": a row is named by it and its place ("Position 2"), the button
   * under the rows says it, and so do the empty state's action and the toast after a removal. "Zeile" by default.
   */
  rowName?: string;
  /** The sentence of the empty editor, such as "Noch keine Position."; "Noch keine Zeile." by default. */
  empty?: string;
  /**
   * Adds a row at the end: the button under the rows, the empty state's action, and Enter in the last cell of the last
   * row (never while an input method composes). The new row's first control takes the focus.
   */
  onAdd?: () => void;
  /** Removes the row at this place: "Entfernen" in its menu. */
  onRemove?: (index: number) => void;
  /**
   * With `onRemove`: puts a removed row back at this place. The removal then shows a toast with "Rückgängig", which
   * brings only that row back, before the row it stood before; what was written meanwhile stays.
   */
  onRestore?: (index: number, row: T) => void;
  /** Moves a row: Alt+↑ or Alt+↓ from any of its cells, its grip at the start, and its menu. */
  onMove?: (from: number, to: number) => void;
};

const LEAD = 28;
const TAIL = 32;
const FIRST = 140;
const OTHER = 80;
/** What a person can focus in a row's cells; a Select's hidden native control is not one. */
/** The input types of a one-line text field, where Enter in the last cell adds the next row. */
const TEXT_TYPES = new Set(["text", "search", "tel", "url", "email", "number", "password"]);
const FOCUSABLE = ':is(input, textarea, button, select, [tabindex]):not([type="hidden"], [aria-hidden="true"], [tabindex="-1"], :disabled)';

/**
 * An editor for rows of several fields, such as the positions of an offer, bank accounts or identifiers. Each row is
 * one box in field height; quiet lines part its fields inside, and space, never a line, parts the rows. A state stands
 * on its cell, never on the box, and a cell at a corner carries the box's inner radius. A long text makes its cell grow.
 * The editor follows the width of its place, not the window: below the least widths of its columns the rows stack, the
 * first field over the whole width and the others two by two under it, each with its label. Tab goes from cell to cell,
 * Enter in the last cell adds a row, Alt+↑/↓ moves one.
 */
export const RowBox = <T extends object>(props: RowBoxProps<T>): JSX.Element => {
  const t = useRowBoxMessages();
  const toast = useToast();
  const id = createUniqueId();
  let grid: HTMLDivElement | undefined;
  let place: HTMLDivElement | undefined;
  let dragged: T | undefined;
  const noun = () => props.rowName ?? t().row;
  const nameOf = (index: number) => `${noun()} ${index + 1}`;
  const movable = () => props.onMove !== undefined;
  const menu = () => props.onMove !== undefined || props.onRemove !== undefined;
  const least = (column: RowBoxColumn<T>, index: number) => column.width ?? (index === 0 ? FIRST : OTHER);
  // The columns of the rows and their floors where the place is narrow: made per editor, as the widths are its own.
  // What every stacked editor shares (labels, the menu in the box, the cells' room) stands in v2.css.
  const rule = () => {
    const own = `.k2-ui [data-k2-rowbox="${id}"]`;
    const grid = `${own} > .k2-rowbox-in > .k2-rowbox-grid.k2-rowbox-grid`;
    const cell = (column: number) => `${grid} > .k2-rowbox-row > .k2-rowbox-box > .k2-rowbox-c:nth-child(${column + 1})`;
    const widths = props.columns.map(least);
    const sum = (columns: readonly number[]) => columns.reduce((total, column) => total + (widths[column] ?? 0), 0);
    const others = widths.map((_, column) => column).slice(1);
    const kept = others.filter((column) => !props.columns[column]?.derived);
    const lead = movable() ? LEAD : 0;
    // below 1024 px a field has 16 px type for 14 px, so its columns need that much more
    const phone = (px: number) => Math.ceil((px * 16) / 14);
    // the room the tracks take, each scaled and rounded as its track is
    const room = (scale: (px: number) => number) =>
      [0, ...others].reduce((total, column) => total + scale(widths[column] ?? 0), 0) + lead + (menu() ? TAIL : 0);
    const tracks = (scale: (px: number) => number) =>
      [
        ...(movable() ? [`${LEAD}px`] : []),
        ...widths.map((width, column) => `minmax(${scale(width)}px, ${column === 0 ? "1fr" : "max-content"})`),
        ...(menu() ? [`${TAIL}px`] : []),
      ].join(" ");
    const same = (px: number) => px;
    // The first field over the whole width, the shown others under it on `perLine` places a floor, in the share of
    // their widths; a last one alone reaches to the end. Each cell gets its line and the corners it stands at.
    const floors = (shown: readonly number[], perLine: number) => {
      const lines = Math.ceil(shown.length / perLine);
      const r = "var(--k2-rowbox-r)";
      const first = shown.length > 0 ? `${r} ${r} 0 0` : r;
      return [
        `${grid} > .k2-rowbox-row > .k2-rowbox-box { grid-template-columns: ${
          shown
            .slice(0, perLine)
            .map((column) => `minmax(0, ${widths[column]}fr)`)
            .join(" ") || "minmax(0, 1fr)"
        }; }`,
        `${cell(0)} { grid-column: 1 / -1; border-radius: ${first}; }`,
        ...others.filter((column) => !shown.includes(column)).map((column) => `${cell(column)} { display: none; }`),
        ...shown.map((column, at) => {
          const place = at % perLine;
          const last = at === shown.length - 1;
          const bottom = Math.floor(at / perLine) === lines - 1;
          return (
            `${cell(column)} { grid-column: ${last && place < perLine - 1 ? `${place + 1} / -1` : "auto"}; ` +
            `border-inline-start-width: ${place === 0 ? 0 : 1}px; border-block-start: 1px solid var(--k2-line); border-radius: 0; ` +
            `border-end-start-radius: ${bottom && place === 0 ? r : 0}; border-end-end-radius: ${last ? r : 0}; }`
          );
        }),
      ].join(" ");
    };
    // "not (min-width)" rather than "<", which the server would write as an entity into the style
    const below = (px: number, body: string) => `@container k2-rowbox-${id} not (min-width: ${px}px) { ${body} }`;
    const stacked =
      `${own} > .k2-rowbox-in { container-name: k2-rowbox-stacked; } ` +
      `${grid} { grid-template-columns: ${movable() ? `${LEAD}px ` : ""}minmax(0, 1fr); --k2-rowbox-span: ${movable() ? 2 : 1} / -1; } ` +
      floors(others, others.length);
    return [
      `${own} { container: k2-rowbox-${id} / inline-size; } ${grid} { grid-template-columns: ${tracks(same)}; }`,
      `@media not all and (min-width: 1024px) { ${grid} { grid-template-columns: ${tracks(phone)}; } }`,
      // below the columns' least widths the rows stack in two floors
      below(room(same), stacked),
      `@media not all and (min-width: 1024px) { ${below(room(phone), stacked)} }`,
      // where the second floor has no room for every field: without the grip and the derived fields
      below(
        sum(others) + lead,
        `${own} > .k2-rowbox-in { container-name: k2-rowbox-stacked k2-rowbox-narrow; } ` +
          `${grid} { grid-template-columns: minmax(0, 1fr); --k2-rowbox-span: 1 / -1; } ${floors(kept, kept.length)}`,
      ),
      // and where even those have no room in one floor, in two floors under the first
      kept.length > 1 ? below(sum(kept), floors(kept, Math.ceil(kept.length / 2))) : "",
    ].join(" ");
  };

  const rowsOf = () => [...(grid?.querySelectorAll<HTMLElement>(":scope > .k2-rowbox-row") ?? [])];
  const controls = (index: number) => [...(rowsOf()[index]?.querySelectorAll<HTMLElement>(`:scope > .k2-rowbox-box ${FOCUSABLE}`) ?? [])];
  const menuOf = (index: number) => rowsOf()[index]?.querySelector<HTMLElement>(":scope > .k2-rowbox-tail button");
  // a menu closes with its focus first; then the row that took the place takes it
  const focusSoon = (target: () => HTMLElement | null | undefined) => requestAnimationFrame(() => target()?.focus());

  const add = () => {
    props.onAdd?.();
    queueMicrotask(() => controls(props.rows.length - 1)[0]?.focus());
  };
  const move = (from: number, to: number) => {
    if (!props.onMove || to < 0 || to >= props.rows.length || from === to) return;
    const cell = controls(from).findIndex((control) => control === document.activeElement);
    props.onMove(from, to);
    // the row's controls are moved in the page, which drops the focus: it stays in the same cell
    if (cell >= 0) queueMicrotask(() => controls(to)[cell]?.focus());
    announce(t().place({ name: nameOf(to), total: props.rows.length }));
  };
  const remove = (index: number) => {
    const removed = props.rows[index];
    if (!props.onRemove || removed === undefined) return;
    const before = props.rows[index - 1];
    const after = props.rows.slice(index + 1);
    props.onRemove(index);
    // the next row's menu, else the way to a new row, else the editor itself (named by its label, its empty state in
    // it), so the focus is never lost to the page
    focusSoon(
      () =>
        menuOf(Math.min(index, props.rows.length - 1)) ??
        place?.querySelector<HTMLElement>(".k2-rowbox-add button, [data-k2-part='Empty'] button") ??
        place,
    );
    const restore = props.onRestore;
    if (!restore) return;
    toast(t().removed({ name: noun() }), {
      undo: () => {
        // before the next row that is still there, else after the one before it
        const next = after.map((row) => props.rows.indexOf(row)).find((at) => at >= 0);
        const at = next ?? (before === undefined ? -1 : props.rows.indexOf(before)) + 1;
        restore(at, removed);
        focusSoon(() => menuOf(at));
      },
    });
  };
  // Taken before the control, so a Select does not open on Alt+↓ and Enter in the last cell adds instead of sending.
  // Only a one-line text field adds on Enter: a Select opens on it, a button presses, a multi-line text breaks its line.
  const key = (event: KeyboardEvent, index: number) => {
    if (isComposingKey(event)) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      if (!props.onMove) return;
      event.preventDefault();
      event.stopPropagation();
      move(index, index + (event.key === "ArrowUp" ? -1 : 1));
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      props.onAdd &&
      index === props.rows.length - 1 &&
      event.target === controls(index).at(-1) &&
      event.target instanceof HTMLInputElement &&
      TEXT_TYPES.has(event.target.type)
    ) {
      event.preventDefault();
      event.stopPropagation();
      add();
    }
  };
  const drag = (event: DragEvent, index: number) => {
    if (dragged === undefined) return;
    event.preventDefault();
    const from = props.rows.indexOf(dragged);
    if (from !== -1 && from !== index) move(from, index);
  };

  return (
    <div class="k2-rowbox" data-k2-part="RowBox" data-k2-rowbox={id} role="group" aria-label={props.label} tabindex="-1" ref={place}>
      <style>{rule()}</style>
      <div class="k2-rowbox-in">
        <div class="k2-rowbox-grid" data-lead={movable() ? "" : undefined} data-tail={menu() ? "" : undefined} ref={grid}>
          <Show when={props.rows.length > 0}>
            <div class="k2-rowbox-head" aria-hidden="true">
              <Show when={movable()}>
                <span />
              </Show>
              <For each={props.columns}>{(column) => <span data-align={column.align}>{column.label}</span>}</For>
              <Show when={menu()}>
                <span />
              </Show>
            </div>
          </Show>
          <For each={props.rows}>
            {(row, index) => {
              const name = () => nameOf(index());
              const states = () => props.columns.map((column) => column.state?.(row));
              const said = `k2-rowbox-${id}-${createUniqueId()}`;
              // each cell's own sentence, while it is wrong (seen) or missing (heard only)
              const problems = () =>
                props.columns.flatMap((column, at) => {
                  const state = states()[at];
                  const text = state === "error" || state === "missing" ? column.problem?.(row) : undefined;
                  return text ? [{ id: `${said}-${at}`, text, seen: state === "error" }] : [];
                });
              const sentences = (seen: boolean) => (
                <For each={problems().filter((problem) => problem.seen === seen)}>
                  {(problem) => (
                    <>
                      <span id={problem.id}>{problem.text}</span>{" "}
                    </>
                  )}
                </For>
              );
              const entries = (): MenuEntry[] => [
                ...(props.onMove
                  ? [
                      {
                        label: t().moveUp,
                        icon: "arrow-up",
                        meta: "Alt ↑",
                        disabled: index() === 0,
                        onClick: () => moveByMenu(index(), index() - 1),
                      },
                      {
                        label: t().moveDown,
                        icon: "arrow-down",
                        meta: "Alt ↓",
                        disabled: index() === props.rows.length - 1,
                        onClick: () => moveByMenu(index(), index() + 1),
                      },
                    ]
                  : []),
                ...(props.onMove && props.onRemove ? ["separator" as const] : []),
                ...(props.onRemove ? [{ label: t().remove, icon: "trash", danger: true, onClick: () => remove(index()) }] : []),
              ];
              return (
                <div
                  class="k2-rowbox-row"
                  role="group"
                  aria-label={name()}
                  on:keydown={{ handleEvent: (event: KeyboardEvent) => key(event, index()), capture: true }}
                  onDragOver={(event) => drag(event, index())}
                  onDrop={(event) => event.preventDefault()}
                >
                  <Show when={movable()}>
                    {/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer only; Alt+↑/↓ moves the row from any cell, and its menu does too */}
                    <span
                      class="k2-rowbox-lead"
                      draggable="true"
                      data-k2-tip={tipText(t().grip)}
                      onDragStart={(event) => {
                        dragged = row;
                        event.dataTransfer?.setData("text/plain", name());
                      }}
                      onDragEnd={() => {
                        dragged = undefined;
                      }}
                    >
                      <Icon name="grip-vertical" />
                    </span>
                  </Show>
                  <div class="k2-rowbox-box">
                    <For each={props.columns}>
                      {(column, at) => (
                        <Cell
                          column={column}
                          row={row}
                          index={index}
                          name={name}
                          state={() => states()[at()]}
                          said={() => problems().find((problem) => problem.id === `${said}-${at()}`)?.id}
                        />
                      )}
                    </For>
                  </div>
                  <Show when={menu()}>
                    <div class="k2-rowbox-tail">
                      <Menu label={t().actions({ name: name() })} items={entries()} />
                    </div>
                  </Show>
                  <div class="k2-hidden-text">{sentences(false)}</div>
                  <Show when={problems().some((problem) => problem.seen)}>
                    <div class="k2-rowbox-msg">{sentences(true)}</div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        <Show
          when={props.rows.length > 0}
          fallback={
            <Empty
              icon="list"
              text={props.empty ?? t().empty}
              action={props.onAdd ? { label: t().add({ name: noun() }), icon: "plus", onClick: add } : undefined}
            />
          }
        >
          <Show when={props.onAdd}>
            <div class="k2-rowbox-add">
              <Button variant="ghost" icon="plus" onClick={add}>
                {noun()}
              </Button>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  );

  function moveByMenu(from: number, to: number) {
    move(from, to);
    focusSoon(() => menuOf(to));
  }
};

/**
 * One cell: its label (hidden while the head names the column, shown where the rows stack), then what the column puts
 * in it. A control in it finds the cell as its field: its name, its problem and whether it is required.
 */
const Cell = <T extends object>(props: {
  column: RowBoxColumn<T>;
  row: T;
  index: () => number;
  name: () => string;
  state: () => RowBoxState | undefined;
  said: () => string | undefined;
}) => {
  const control = createUniqueId();
  const label = createUniqueId();
  let named: (() => void) | undefined;
  // the content is made first, so the cell knows whether a control (a Select) names itself by the label's id
  const content = (
    <FieldContext.Provider
      value={{
        control,
        label,
        get invalid() {
          return props.state() === "error";
        },
        get required() {
          return props.column.required === true;
        },
        get described() {
          return props.said();
        },
        group: () => {},
        named: (focus) => {
          named = focus;
        },
      }}
    >
      {props.column.cell(props.row, props.index)}
    </FieldContext.Provider>
  );
  // The column's word is what a stacked row shows; the name is one text of its own ("Menge, Position 2"), as a hidden
  // part beside the word would be read with a break inside.
  const words = (
    <>
      <span aria-hidden="true">{props.column.label}</span>
      <span class="k2-hidden-text">
        {props.column.label}, {props.name()}
      </span>
    </>
  );
  return (
    <div class="k2-rowbox-c" data-align={props.column.align} data-state={props.state()} data-text={props.column.text ? "" : undefined}>
      <Show
        when={!props.column.text && !named}
        fallback={
          // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a pointer shortcut like a native label's, as Field's; the control it names is the keyboard target
          <span class="k2-rowbox-l" id={label} onClick={() => named?.()}>
            {words}
          </span>
        }
      >
        <label class="k2-rowbox-l" id={label} for={control}>
          {words}
        </label>
      </Show>
      {content}
    </div>
  );
};
