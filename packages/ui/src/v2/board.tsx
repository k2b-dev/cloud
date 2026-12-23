import { Link } from "@k2b/ssr/nav";
import { createEffect, createMemo, For, type JSX, onCleanup, onMount, children as resolveChildren, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { DefaultIllustration } from "../internal/illustration";
import { motifFor } from "../internal/motif-for";
import { bindLongPress, dressDragCopies, useBoardOrder, useSizeChoice } from "./behavior/board";
import { useBehaviorMessages } from "./behavior/messages";
import { useBoardMessages } from "./board-messages";
import { ActionButton, Button } from "./button";
import { Icon } from "./icon";
import { Mark } from "./marks";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";
import type { Action, OnNavigate } from "./types";

/** How much of the board a tile takes: small one column, medium two, large two columns and two rows. */
export type BoardSize = "small" | "medium" | "large";

const sizes: readonly BoardSize[] = ["small", "medium", "large"];
/** The letters of the sizes, the same in every language (as on clothes); the full word is the name. */
const letters: Record<BoardSize, string> = { small: "S", medium: "M", large: "L" };

export type BoardTile = {
  /** Its key on the board, stable while it stands there; the order of `tiles` is the reading order. */
  id: string;
  size: BoardSize;
  /** Its name in the head, such as "Heute". */
  title: string;
  /**
   * Where it comes from, quiet after the name, such as the app "Spaces"; a small tile on the phone leaves it out, and
   * a source that only repeats the name ("Wetter" from the app "Wetter") is not shown.
   */
  source?: string;
  /** The Tabler icon of its mark. */
  icon: string;
  /** The colour of its mark: the colour of what it shows (the app it comes from). */
  color?: string;
  /** Its own page: "↗" at the end of its head, while the board is not arranged. */
  href?: string;
  /** The sizes it offers while the board is arranged, in the order small, medium, large; all three when not set. */
  sizes?: readonly BoardSize[];
  /** It has settings: "Einstellen" among its tools while the board is arranged. */
  onSettings?: () => void;
};

/**
 * A name as compared, the same on the server and in every browser: composed Unicode, one space between words, and
 * lower case without a locale, so no runtime's language turns "INBOX" into something else.
 */
const sameName = (name: string) => name.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
/** The source a tile shows: none when it only repeats the tile's name. */
const sourceOf = (tile: BoardTile): string | undefined =>
  tile.source && sameName(tile.source) !== sameName(tile.title) ? tile.source : undefined;

export type BoardArrange = {
  /** The new order of every tile's `id`, after a drag, a keyboard move, or ← →. */
  onOrder: (order: string[]) => void;
  /** A tile takes another of its sizes. */
  onSize: (id: string, size: BoardSize) => void;
  /** A tile leaves the board (×, or Delete on the tile). */
  onRemove: (id: string) => void;
  /** Nothing can change now, such as while the board is saved. */
  disabled?: boolean;
};

export type BoardProps<T extends BoardTile> = {
  /** The name of the board for assistive technology, such as "Widgets". */
  label: string;
  tiles: readonly T[];
  /** The content of one tile, under its head: a `List`, `Facts`, `Text`, a state (`Loading`, `Failed`, `Empty`). */
  children: (tile: T) => JSX.Element;
  /**
   * The board is arranged: every tile gets its grip, its sizes, its settings, ← → and ×; its content rests. Tiles move
   * by drag (touch included), or on the keyboard: Space lifts the tile in focus, the arrows move it, Space drops it,
   * Escape puts it back; Delete removes it.
   */
  arrange?: BoardArrange;
  /** A long press on a tile while the board is not arranged: the page arranges it (sets `arrange`). */
  onArrange?: () => void;
  /** Nothing on the board: a sign, a title, one sentence and the way to add, in the room of the board. */
  empty?: { icon: string; title: string; text: string; action?: Action };
  /** Quiet things under the tiles on the board's ground, such as the legal links of a start page: an `Inline`. */
  foot?: JSX.Element;
  onNavigate?: OnNavigate;
};

/** A press this long on a tile asks to arrange the board. */
const LONG_PRESS_MS = 550;

/**
 * Tiles of an overview in a grid, each a framed block with its mark, name and source in the head and its content
 * below: four columns on a wide board (from about 960 px), two below, and on the phone a medium or large tile takes
 * the whole width while two small ones stand side by side. A row of the grid is 172 px high; on the phone a tile is as
 * high as its content. Arranged (`arrange`), the person moves, sizes, sets and removes tiles; the board keeps no order
 * of its own, `arrange` reports every change.
 */
export function Board<T extends BoardTile>(incoming: BoardProps<T>) {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  // made once and read from here: a `Show` that read the prop again would make it again, and a hydrating browser
  // would look for nodes the server never sent
  const foot = resolveChildren(() => props.foot);
  const t = useBoardMessages();
  const behavior = useBehaviorMessages();
  const byId = createMemo(() => new Map(props.tiles.map((tile) => [tile.id, tile])));
  const ids = createMemo(() => props.tiles.map((tile) => tile.id), undefined, {
    equals: (before, after) => before.length === after.length && before.every((id, index) => id === after[index]),
  });
  const locked = () => !props.arrange || props.arrange.disabled === true;
  const order = useBoardOrder(() => ({
    value: ids(),
    onValueChange: (next: string[]) => props.arrange?.onOrder(next),
    label: (key: string) => byId().get(key)?.title,
    messages: behavior,
    disabled: locked(),
  }));
  let root: HTMLElement | undefined;
  const tileElement = (id: string) => root?.querySelector<HTMLElement>(`[data-k2-board-tile="${CSS.escape(id)}"]`) ?? undefined;

  const remove = (id: string) => {
    if (locked()) return;
    const at = ids().indexOf(id);
    const next = ids()[at + 1] ?? ids()[at - 1];
    props.arrange?.onRemove(id);
    // the focus goes to the tile that takes its place, so the keyboard stays on the board
    queueMicrotask(() => (next ? tileElement(next) : root)?.focus({ preventScroll: true }));
  };
  const step = (id: string, by: -1 | 1) => {
    if (locked()) return;
    order.move(id, ids().indexOf(id) + by);
  };

  if (!isServer) {
    onMount(() => {
      if (!root) return;
      const release = bindLongPress(
        root,
        () => {
          if (!props.arrange) props.onArrange?.();
        },
        LONG_PRESS_MS,
      );
      onCleanup(release);
    });
    // the dragged copy is dressed only while the board is arranged, the only time a tile can be dragged
    createEffect(() => {
      if (!props.arrange || !root) return;
      onCleanup(dressDragCopies(root));
    });
  }

  const Tile = (tileProps: { id: string }) => {
    const tile = () => byId().get(tileProps.id);
    const name = () => tile()?.title ?? tileProps.id;
    const offered = () => sizes.filter((size) => (tile()?.sizes ?? sizes).includes(size));
    const at = () => ids().indexOf(tileProps.id);
    return (
      <Show when={tile()}>
        {(current) => (
          <order.Tile
            value={tileProps.id}
            class="k2-board-tile"
            data-k2-part="Board.Tile"
            data-k2-board-tile={tileProps.id}
            data-size={current().size}
            role="group"
            aria-roledescription={t().tile}
            aria-label={sourceOf(current()) ? `${current().title}, ${sourceOf(current())}` : current().title}
            tabindex={props.arrange ? undefined : "-1"}
            onKeyDown={(event: KeyboardEvent) => {
              if (event.target !== event.currentTarget || order.lifted() !== undefined) return;
              if (event.key !== "Delete" && event.key !== "Backspace") return;
              event.preventDefault();
              remove(tileProps.id);
            }}
          >
            <div class="k2-board-head">
              <Show when={props.arrange}>
                <order.Grip value={tileProps.id} class="k2-board-grip" aria-hidden="true" data-k2-tip={tipText(t().grip({ name: name() }))}>
                  <Icon name="grip-vertical" />
                </order.Grip>
              </Show>
              <Mark icon={current().icon} color={current().color} />
              <span class="k2-board-title">{current().title}</span>
              <Show when={sourceOf(current())}>{(source) => <span class="k2-board-source">{source()}</span>}</Show>
              <Show when={!props.arrange && current().href}>
                {(href) => (
                  <Link class="k2-board-go" href={href()} aria-label={t().open({ name: name() })} onNavigate={props.onNavigate}>
                    <Icon name="arrow-up-right" />
                  </Link>
                )}
              </Show>
            </div>
            <div class="k2-board-body" inert={props.arrange ? true : undefined}>
              {props.children(current())}
            </div>
            <Show when={props.arrange}>
              {(arrange) => (
                <div class="k2-board-tools">
                  <Show when={offered().length > 1}>
                    <SizeChoice
                      label={t().size({ name: name() })}
                      value={current().size}
                      offered={offered()}
                      disabled={arrange().disabled}
                      onChange={(size) => arrange().onSize(tileProps.id, size)}
                    />
                  </Show>
                  <Show when={current().onSettings}>
                    {(open) => (
                      // a small tile has room for the symbol alone; its name stays the same
                      <Show
                        when={current().size !== "small"}
                        fallback={
                          <Button
                            icon="settings"
                            label={t().settingsOf({ name: name() })}
                            disabled={arrange().disabled}
                            onClick={() => open()()}
                          />
                        }
                      >
                        <Button
                          icon="settings"
                          label={t().settingsOf({ name: name() })}
                          disabled={arrange().disabled}
                          onClick={() => open()()}
                        >
                          {t().settings}
                        </Button>
                      </Show>
                    )}
                  </Show>
                  <span class="k2-board-moves">
                    <Button
                      variant="ghost"
                      icon="chevron-left"
                      label={t().forward({ name: name() })}
                      disabled={arrange().disabled || at() <= 0}
                      onClick={() => step(tileProps.id, -1)}
                    />
                    <Button
                      variant="ghost"
                      icon="chevron-right"
                      label={t().back({ name: name() })}
                      disabled={arrange().disabled || at() >= ids().length - 1}
                      onClick={() => step(tileProps.id, 1)}
                    />
                    <Button
                      variant="ghost"
                      icon="x"
                      label={t().remove({ name: name() })}
                      disabled={arrange().disabled}
                      onClick={() => remove(tileProps.id)}
                    />
                  </span>
                </div>
              )}
            </Show>
          </order.Tile>
        )}
      </Show>
    );
  };

  return (
    <section
      ref={root}
      class="k2-board"
      data-k2-part="Board"
      aria-label={props.label}
      data-arranged={props.arrange ? "" : undefined}
      tabindex="-1"
    >
      <Show
        when={props.tiles.length > 0 || !props.empty}
        fallback={
          <Show when={props.empty}>
            {(empty) => (
              <div class="k2-board-empty">
                <DefaultIllustration name={motifFor(empty().icon)} />
                <span class="k2-board-empty-title">{empty().title}</span>
                <span class="k2-board-empty-text">{empty().text}</span>
                <Show when={empty().action}>{(action) => <ActionButton action={action()} variant="primary" />}</Show>
              </div>
            )}
          </Show>
        }
      >
        <order.Root class="k2-board-grid">
          {(state: { order?: string[] }) => <For each={state.order ?? ids()}>{(id) => <Tile id={id} />}</For>}
        </order.Root>
      </Show>
      <Show when={foot()}>
        <div class="k2-board-foot">{foot()}</div>
      </Show>
    </section>
  );
}

/**
 * The sizes a tile can take, S M L, one chosen (a radio group), as among the tools of an arranged tile: for a place
 * that offers a tile before it stands on the board, such as a row of a gallery of widgets.
 */
export const BoardSizes = (props: {
  /** The name of the choice, such as "Größe von Wetter". */
  label: string;
  value: BoardSize;
  /** The sizes on offer, in the order small, medium, large. */
  offered: readonly BoardSize[];
  disabled?: boolean;
  onChange: (size: BoardSize) => void;
}) => <SizeChoice {...props} />;

/** The sizes of one tile: S, M, L, one chosen (a radio group). */
const SizeChoice = (incoming: {
  label: string;
  value: BoardSize;
  offered: readonly BoardSize[];
  disabled?: boolean;
  onChange: (size: BoardSize) => void;
}) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useBoardMessages();
  const choice = useSizeChoice(() => ({
    value: props.value,
    disabled: props.disabled,
    onValueChange: (value: string) => {
      const size = sizes.find((each) => each === value);
      if (size && size !== props.value) props.onChange(size);
    },
  }));
  return (
    <choice.Root class="k2-board-sizes" aria-label={props.label}>
      <For each={props.offered}>
        {(size) => (
          <choice.Item value={size} class="k2-board-size" aria-label={t()[size]} data-k2-tip={tipText()}>
            {letters[size]}
          </choice.Item>
        )}
      </For>
    </choice.Root>
  );
};
