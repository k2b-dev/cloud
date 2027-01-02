import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { ringOnReturn } from "../internal/focus-return";
import { KeyedFor } from "../internal/keyed-for";
import { isVisible } from "../internal/visible";
import { type RowProps, VisuallyHidden } from "./content";
import { linkOr } from "./link";
import { Loading } from "./loading";
import { Icon, Mark } from "./marks";
import { usePendingMessages } from "./pending-messages";
import { keepRowFocus, useRowFocusLeft } from "./row-focus";
import { tipText } from "./tips";

/**
 * One kind of work. The app supplies the words, including formatted amounts and deadlines.
 *
 * The `label` says which tile an item is: when the list changes, the item with the same label keeps its tile and the
 * focus on it, also as a new object, at another place or with another count. Equal labels are told apart by their
 * order. So keep the label while a filter is set, and put a number that changes into `count`.
 */
export type PendingItem = Pick<RowProps, "href" | "onNavigate" | "onOpen" | "end"> & {
  /** Its symbol, quiet or red with a `bad` deadline, or its image. The `color` of the mark has no effect on the symbol. */
  mark?: RowProps["mark"];
  label: string;
  /** Leave it out for a hint without a number. */
  count?: number | string;
  detail?: string;
  amount?: string;
  due?: { label: string; tone?: "warn" | "bad" };
  /** The filter of this tile is set: the tile stays highlighted, and its `href` or `onOpen` takes the filter away. */
  current?: boolean;
};

export type PendingProps = {
  /** The name of the section for assistive technology. No heading is visible. */
  label: string;
  items: readonly PendingItem[];
  /** Holds the space until the first items are there. With items it changes nothing, so a refresh keeps the tiles. */
  loading?: boolean;
};

/** A narrow section shows this many tiles of a list that is longer by two or more; one more tile opens the rest. */
const FIRST = 3;

/** The link or button of a tile. */
const openerOf = (tile: Element | null | undefined) => tile?.querySelector<HTMLElement>('[data-k2-slot="open"]');

type TileProps = { item: PendingItem; folded: boolean; measured: () => unknown; onFocus: (tile: HTMLElement) => void; onBlur: () => void };

const Tile = (props: TileProps) => {
  const t = usePendingMessages();
  const end = resolveChildren(() => props.item.end);
  const isButton = () => props.item.href === undefined && props.item.onOpen !== undefined;
  const opens = () => props.item.href !== undefined || isButton();
  const isSet = () => opens() && !!props.item.current;
  const [cut, setCut] = createSignal(false);
  let tile!: HTMLDivElement;
  createEffect(() => {
    props.measured();
    void props.item;
    setCut([...tile.querySelectorAll(".k2-pending-label, .k2-pending-detail")].some((text) => text.scrollWidth > text.clientWidth));
  });
  const whole = () => {
    const { count, label, detail, amount, due } = props.item;
    return [count === undefined ? label : `${count} ${label}`, detail, amount, due?.label].filter(Boolean).join(", ");
  };
  const tip = () => [cut() && whole(), isSet() && t().clear].filter(Boolean).join(". ");
  return (
    <div
      ref={tile}
      class="k2-pending-tile"
      data-opens={opens() ? "" : undefined}
      data-set={isSet() ? "" : undefined}
      data-folded={props.folded ? "" : undefined}
      onFocusIn={() => props.onFocus(tile)}
      onFocusOut={() => props.onBlur()}
    >
      <Dynamic
        component={linkOr(props.item.href, isButton() ? "button" : "span")}
        class="k2-pending-target"
        data-k2-slot={opens() ? "open" : undefined}
        data-single={props.item.detail || props.item.due ? undefined : ""}
        data-k2-tip={tip() ? tipText(tip()) : undefined}
        type={isButton() ? "button" : undefined}
        href={props.item.href}
        onNavigate={props.item.onNavigate}
        onClick={() => props.item.onOpen?.()}
        aria-current={!isButton() && isSet() ? "true" : undefined}
        aria-pressed={isButton() && props.item.current !== undefined ? (props.item.current ? "true" : "false") : undefined}
      >
        <Show when={props.item.mark}>
          {(mark) => (
            <span class="k2-pending-symbol" data-tone={props.item.due?.tone === "bad" ? "bad" : undefined}>
              <Show when={mark().image || mark().video} fallback={<Icon name={mark().icon} label={mark().label} />}>
                <Mark {...mark()} />
              </Show>
            </span>
          )}
        </Show>
        <span class="k2-pending-text">
          <span class="k2-pending-line">
            <span class="k2-pending-label">
              <Show when={props.item.count !== undefined}>
                <b>{props.item.count}</b>{" "}
              </Show>
              {props.item.label}
            </span>
            <Show when={props.item.amount}>
              <span class="k2-pending-amount">{props.item.amount}</span>
            </Show>
          </span>
          <Show when={props.item.detail || props.item.due}>
            <span class="k2-pending-line" data-quiet="">
              <Show when={props.item.detail}>
                <span class="k2-pending-detail">{props.item.detail}</span>
              </Show>
              <Show when={props.item.due}>
                {(due) => (
                  <span class="k2-pending-due" data-tone={due().tone}>
                    {due().label}
                  </span>
                )}
              </Show>
            </span>
          </Show>
        </span>
        <Show when={isSet()}>
          <VisuallyHidden>{t().clear}</VisuallyHidden>
          <span class="k2-pending-clear">
            <Icon name="x" />
          </span>
        </Show>
      </Dynamic>
      <Show when={end()}>
        <span class="k2-pending-end">{end()}</span>
      </Show>
    </div>
  );
};

/** The tile that opens the rest of the list in a narrow section, and closes it again. */
const More = (props: { open: boolean; rest: readonly PendingItem[]; onToggle: () => void; onFocus: () => void; onBlur: () => void }) => {
  const t = usePendingMessages();
  const words = () => t().more.split("{n}");
  return (
    <div class="k2-pending-tile" data-more="" data-opens="" onFocusIn={() => props.onFocus()} onFocusOut={() => props.onBlur()}>
      <button
        type="button"
        class="k2-pending-target"
        data-k2-slot="open"
        data-single={props.open ? "" : undefined}
        aria-expanded={props.open ? "true" : "false"}
        onClick={() => props.onToggle()}
      >
        <span class="k2-pending-symbol">
          <Icon name={props.open ? "chevron-up" : "chevron-down"} />
        </span>
        <span class="k2-pending-text">
          <Show
            when={!props.open}
            fallback={
              <span class="k2-pending-line">
                <span class="k2-pending-label">{t().less}</span>
              </span>
            }
          >
            <span class="k2-pending-line">
              <span class="k2-pending-label">
                {words()[0]}
                <b>{props.rest.length}</b>
                {words()[1]}
              </span>
            </span>
            <span class="k2-pending-line" data-quiet="">
              <span class="k2-pending-detail">{props.rest.map((item) => item.label).join(", ")}</span>
            </span>
          </Show>
        </span>
      </button>
    </div>
  );
};

/** The tiles of a list with items: which of them a narrow section shows, and where the focus goes when they change. */
const Tiles = (props: { items: readonly PendingItem[] }) => {
  const [open, setOpen] = createSignal(false);
  const [measured, measure] = createSignal(undefined, { equals: false });
  // The tile that has the focus stays visible, also when its filter was just taken away.
  const [held, setHeld] = createSignal<{ tile: HTMLElement; item: () => PendingItem }>();
  const isLong = () => props.items.length > FIRST + 1;
  const rest = createMemo(() => (isLong() ? props.items.slice(FIRST).filter((item) => !item.current) : []));
  const folded = createMemo(() => rest().filter((item) => item !== held()?.item()));
  const left = useRowFocusLeft();
  let grid!: HTMLDivElement;
  let onMore = false;
  const more = () => grid.querySelector<HTMLElement>("[data-more]");
  const isNarrow = () => {
    const button = more();
    return !!button && isVisible(button);
  };
  // Where nothing is folded, the tile lets go at once. In a folded list it stays until the list changes: a tile that
  // goes away under a press moves what the press aimed at.
  const letGo = () => {
    if ((open() || !isNarrow()) && !held()?.tile.contains(document.activeElement)) setHeld(undefined);
  };
  // A browser takes the focus from an element that moves, and a tile that turns from a link into a button is another one.
  let lost: { tile: HTMLElement; ring: boolean } | undefined;
  createComputed(
    on(
      () => props.items,
      () => {
        const was = held();
        const active = document.activeElement;
        lost = was?.tile.contains(active) ? { tile: was.tile, ring: ringOnReturn(active) } : undefined;
        if (!lost) setHeld(undefined);
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => props.items,
      () => {
        const active = document.activeElement;
        if (!lost?.tile.isConnected || (active && active !== document.body)) return;
        const options: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: lost.ring };
        openerOf(lost.tile)?.focus(options);
      },
      { defer: true },
    ),
  );
  onMount(() => {
    const size = new ResizeObserver(() => {
      measure();
      letGo();
      // the section became wide while the focus was on "Show more", which is gone there
      if (!onMore || isNarrow()) return;
      onMore = false;
      openerOf(more()?.previousElementSibling)?.focus({ preventScroll: true });
    });
    size.observe(grid);
    void document.fonts.ready.then(() => measure());
    const letFocusGo = keepRowFocus(grid, {
      rows: () => [...grid.querySelectorAll<HTMLElement>(":scope > .k2-pending-tile")].filter((tile) => isVisible(tile)),
      left,
    });
    onCleanup(() => {
      size.disconnect();
      letFocusGo();
    });
  });
  return (
    <div ref={grid} class="k2-pending-grid" data-four={props.items.length === 4 ? "" : undefined} data-open={open() ? "" : undefined}>
      <KeyedFor each={props.items} by={(item) => item.label}>
        {(item) => (
          <Tile
            item={item()}
            folded={folded().includes(item())}
            measured={measured}
            onFocus={(tile) => setHeld({ tile, item })}
            onBlur={() => queueMicrotask(letGo)}
          />
        )}
      </KeyedFor>
      <Show when={(open() ? rest() : folded()).length}>
        <More
          open={open()}
          rest={folded()}
          onToggle={() => {
            setHeld(undefined);
            setOpen(!open());
          }}
          onFocus={() => (onMore = true)}
          onBlur={() => {
            if (isNarrow()) onMore = false;
          }}
        />
      </Show>
    </div>
  );
};

/** Placeholders for one row of tiles: the stylesheet shows as many as there are columns. */
const Placeholders = () => (
  <div class="k2-pending-grid">
    <For each={[1, 2, 3]}>
      {(place) => (
        <div class="k2-pending-tile" data-place={place}>
          <span class="k2-pending-target">
            <span class="k2-pending-text">
              <span class="k2-pending-line">
                <Loading.Text width="55%" said={place === 1} />
              </span>
              <span class="k2-pending-line" data-quiet="">
                <Loading.Text width="80%" />
              </span>
            </span>
          </span>
        </div>
      )}
    </For>
  </div>
);

/**
 * Work that needs attention above a list, one calm tile for each kind. A tile leads to its work, or sets the filter
 * that shows it: with `current` it stays highlighted, and a second press takes the filter away. The section scrolls
 * with the content and is absent when there is no work.
 */
export const Pending = (props: PendingProps) => {
  // a copy, so a list that changes in place counts as a new one
  const items = createMemo(() => [...props.items]);
  return (
    <Show when={items().length || props.loading}>
      <section class="k2-pending" data-k2-part="Pending" aria-label={props.label} aria-busy={items().length ? undefined : "true"}>
        <Show when={items().length} fallback={<Placeholders />}>
          <Tiles items={items()} />
        </Show>
      </section>
    </Show>
  );
};
