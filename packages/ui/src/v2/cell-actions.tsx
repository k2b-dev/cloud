import { Link } from "@k2b/ssr/nav";
import { createComputed, createMemo, Index, on, onCleanup, Show } from "solid-js";
import { announce } from "./announce";
import { useCellActionMessages } from "./cell-action-messages";
import type { Column } from "./content";
import { Icon } from "./marks";
import { tipText } from "./tips";
import type { ColumnWidth, OnNavigate } from "./types";

/** One thing a person can do with a row, in the row's own cell (`Column actions`). */
export type CellAction = {
  label: string;
  /** A Tabler icon name without the `ti-` prefix. */
  icon: string;
  /** Deletes, removes or revokes: red under the pointer. */
  danger?: boolean;
  /** Why it cannot be done now, in words a person understands. It stays readable and takes no press. */
  blocked?: string;
} & (
  | { href: string; onNavigate?: OnNavigate; onClick?: undefined; pressed?: undefined }
  | {
      href?: undefined;
      onNavigate?: undefined;
      /** Show the new state in the same click, such as `{ state: "running" }`. The table reads no returned value. */
      onClick: () => unknown;
      /** A switch, such as a bookmark: whether it is on. It can be pressed again at once. */
      pressed?: boolean;
    }
);

/** What became of an action. The table draws it in the whole place of the action. */
export type CellStatus =
  | { state: "running"; label: string }
  /** With `undo` the whole result is the button that takes it back. */
  | { state: "done"; label: string; icon?: string; undo?: () => unknown }
  /** The whole place tries again; the reason is said by the pointer's hint and by assistive technology. */
  | { state: "failed"; label: string; reason: string; retry: () => unknown }
  /** Nothing can be done with this row; the reason stands in the cell. */
  | { state: "blocked"; reason: string };

/** One symbol of a row. A row that has none there returns nothing, and its place stays empty. */
type SymbolOf<T> = (row: T) => CellAction | CellStatus | undefined;

type ActionsHead<T> = Pick<Column<T>, "title" | "hideable" | "drop" | "from"> & { id?: string } & {
  // a column holds text or actions, never both
  [Key in Exclude<keyof Column<T>, "actions" | "id" | "title" | "hideable" | "drop" | "from" | "width">]?: undefined;
} & { editor?: undefined; actions: { name: (row: T) => string } };

/** A column of actions that fill their cells, instead of text. */
export type ActionsColumn<T> = ActionsHead<T> &
  (
    | {
        actions: {
          /** What the row is called, so that assistive technology says which row an action belongs to. */
          name: (row: T) => string;
          /** One or two actions in words with a symbol, or what became of them. An empty list leaves the cell empty. */
          words: (row: T) => readonly [] | readonly [CellAction] | readonly [CellAction, CellAction] | CellStatus;
          symbols?: undefined;
        };
        /** Room for the longest words: 240 px by default, and down to 120 px where a person makes it narrower. */
        width?: ColumnWidth;
      }
    | {
        actions: {
          name: (row: T) => string;
          /** One to three symbols, one function each, so every symbol stands at the same place in every row. */
          symbols: readonly [SymbolOf<T>] | readonly [SymbolOf<T>, SymbolOf<T>] | readonly [SymbolOf<T>, SymbolOf<T>, SymbolOf<T>];
          words?: undefined;
        };
        /** The table gives each symbol 44 px and 1 px to the line before them. */
        width?: undefined;
      }
  );

export type TableColumn<T, Id extends string = string> = Column<T, Id> | ActionsColumn<T>;

type State = "ready" | CellStatus["state"];
type Part = {
  state: State;
  icon: string;
  /** The words that stand there. */
  text: string;
  /** What assistive technology hears before the row's name. */
  says: string;
  tip: string;
  /** What a press does, for the news after it. */
  run?: () => unknown;
  /** The symbol of the way back, at the end of words. */
  back?: string;
  reason?: string;
  danger?: boolean;
  pressed?: boolean;
  href?: string;
  onNavigate?: OnNavigate;
};
/** Whether a press on the part does something; it then answers the pointer. */
const isLive = (part: Part) => part.run !== undefined || part.href !== undefined;

const STATE_ICON = { running: "loader-2", done: "check", failed: "alert-triangle", blocked: "info-circle" } as const;

/**
 * The content of an action cell: one to three controls that share it, whatever state each is in. A long table draws dozens
 * of them at each step of a scroll, and Safari takes as long for each element, whatever it is (#7612). So two words stand
 * in the cell without a box around them, and one that can be pressed holds its text and draws its symbol without elements.
 */
export const ActionCell = <T,>(props: { column: ActionsColumn<T>; row: () => T; cell: () => HTMLElement | undefined }) => {
  const t = useCellActionMessages();
  const words = () => props.column.actions.words !== undefined;
  const partOf = (value: CellAction | CellStatus | undefined): Part | undefined => {
    if (!value) return undefined;
    if (!("state" in value)) {
      const { label, icon, danger, blocked, href, onNavigate, onClick, pressed } = value;
      if (blocked !== undefined) return { state: "ready", icon, text: label, says: label, tip: blocked, reason: blocked };
      return { state: "ready", icon, text: label, says: label, tip: label, danger, pressed, href, onNavigate, run: onClick };
    }
    if (value.state === "blocked")
      return { state: "blocked", icon: STATE_ICON.blocked, text: value.reason, says: value.reason, tip: value.reason };
    const { state, label } = value;
    const plain = { state, icon: STATE_ICON[state], text: label, says: label, tip: label };
    if (state === "failed") {
      const says = `${label}: ${value.reason}. ${t().retry}`;
      return { ...plain, says, tip: `${value.reason}. ${t().retry}`, run: value.retry, back: "refresh" };
    }
    if (state === "running") return plain;
    const icon = value.icon ?? plain.icon;
    if (!value.undo) return { ...plain, icon };
    const says = `${label}. ${t().undo}`;
    return { ...plain, icon, says, tip: says, run: value.undo, back: "arrow-back-up" };
  };
  const parts = createMemo((): readonly (Part | undefined)[] => {
    const { actions } = props.column;
    const row = props.row();
    if (actions.symbols) return actions.symbols.map((symbol) => partOf(symbol(row)));
    const value = actions.words(row);
    return "state" in value ? [partOf(value)] : value.map(partOf);
  });
  const name = createMemo(() => props.column.actions.name(props.row()));

  // The focus stays in the cell when the action that had it makes way for its result.
  createComputed(
    on(
      parts,
      () => {
        const cell = props.cell();
        const focused = cell && document.activeElement;
        if (!focused || !cell.contains(focused)) return;
        queueMicrotask(() => {
          if (!focused.isConnected && (!document.activeElement || document.activeElement === document.body))
            cell.querySelector<HTMLElement>(".k2-act")?.focus({ preventScroll: true });
        });
      },
      { defer: true },
    ),
  );
  // Says what a press of this person led to, not what the page of its own learns about a row.
  let waits: number | undefined;
  createComputed(
    on(
      parts,
      (now, before) => {
        if (waits === undefined) return;
        const part = now[waits] ?? now[0];
        const was = before?.[waits] ?? before?.[0];
        if (!part || part.says === was?.says) return;
        announce(`${part.reason ?? part.says}: ${name()}`, { assertive: part.state === "failed" });
        if (part.state !== "running") waits = undefined;
      },
      { defer: true },
    ),
  );

  const press = (index: number, part: Part) => {
    if (!part.run) return;
    // a switch says its own state
    if (part.pressed === undefined) waits = index;
    part.run();
  };
  onCleanup(() => {
    waits = undefined;
  });

  const face = (part: () => Part) => (
    <>
      <Icon name={part().icon} />
      <Show when={words()}>
        <span class="k2-act-word">{part().text}</span>
        <Show when={part().back}>{(back) => <Icon name={back()} />}</Show>
      </Show>
    </>
  );

  /** Words that only wait for a press: the button itself draws them and their symbol. */
  const plain = (part: Part) => words() && part.state === "ready" && part.run !== undefined;
  const half = (index: number) => (words() && parts().length === 2 ? (index ? "second" : "first") : undefined);

  const controls = (
    <Index each={parts()}>
      {(part, index) => (
        <Show when={part()} fallback={<span />}>
          {(part) => (
            <Show
              when={part().href}
              fallback={
                // written out, not `linkOr`: a long list draws dozens of these while it scrolls
                <button
                  type="button"
                  class={plain(part()) ? `k2-act ti-${part().icon}` : "k2-act"}
                  data-plain={plain(part()) ? "" : undefined}
                  data-half={half(index)}
                  onClick={() => press(index, part())}
                  data-state={part().state === "ready" ? undefined : part().state}
                  data-live={isLive(part()) ? "" : undefined}
                  data-danger={part().danger ? "" : undefined}
                  aria-label={`${part().says}: ${name()}`}
                  aria-disabled={isLive(part()) ? undefined : "true"}
                  aria-busy={part().state === "running" ? "true" : undefined}
                  aria-pressed={part().pressed}
                  aria-description={part().reason}
                  data-k2-tip={tipText(part().tip)}
                  data-k2-slot={`act-${index}`}
                >
                  <Show when={plain(part())} fallback={face(part)}>
                    {part().text}
                  </Show>
                </button>
              }
            >
              {(href) => (
                <Link
                  class="k2-act"
                  data-half={half(index)}
                  href={href()}
                  onNavigate={part().onNavigate}
                  data-live=""
                  data-danger={part().danger ? "" : undefined}
                  aria-label={`${part().says}: ${name()}`}
                  data-k2-tip={tipText(part().tip)}
                  data-k2-slot={`act-${index}`}
                >
                  {face(part)}
                </Link>
              )}
            </Show>
          )}
        </Show>
      )}
    </Index>
  );
  // a column holds words or symbols for good
  return words() ? (
    controls
  ) : (
    <span class="k2-acts" data-form="symbols">
      {controls}
    </span>
  );
};
