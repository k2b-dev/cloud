import { dnd } from "@k2b/stdlib/solid";
import { Avatar, Empty, Icon, Menu, type MenuEntry, useLocale, usePhone } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { type Board, type BoardCard, type BoardColumn, before } from "../views/board";
import { viewMessages } from "../views/messages";

export type BoardScreenProps = {
  board: Board;
  /** The table's name, the board's name for assistive technology. */
  label: string;
  /** What the columns stand for: the choice's label, such as "Status". */
  field: string;
  /** A column's sum in the page's words, absent without a sum field. */
  sum: (column: BoardColumn) => string | undefined;
  /** A new record in a column, its choice already set; without Write none. */
  newIn?: (column: BoardColumn) => string;
  /** The card a refused change marks until the next move or for a while. */
  marked?: string;
  /** The view's order within a column, where a moved card stands. */
  direction: "asc" | "desc";
  /** Cards whose change runs: they stay where they went, busy, and do not lift until it answers. */
  moving?: ReadonlySet<string>;
  /** Columns whose next cards load now. */
  loading: ReadonlySet<string>;
  /** Moves a card to the column of `key` (Write); the board shows it there once the base wrote it. */
  onMove?: (card: BoardCard, key: string | null) => void;
  /** Loads a column's next cards ("N weitere"). */
  onMore: (column: BoardColumn) => void;
};

type DragMeta = { card: BoardCard };
type DropMeta = { column: number };

/** A column's own key for the screen: an option, or "" for the records without a value (no option is empty). */
const keyOf = (column: Pick<BoardColumn, "key">) => column.key ?? "";

/**
 * A view's tiles in columns of a choice (mockup `cloud/grids-v2-templates-board` v5, parts 3 and 4; markup and CSS
 * ported in `styles/grids-board.port.css`). A card moves by dragging it to another column, with the keys (Space lifts
 * it, the arrows choose the column, Enter puts it down, Escape cancels) or through its menu (right-click, a long press,
 * Shift+F10); every move is a change of the record through the same service as any edit, which its rules may refuse.
 * On the phone the columns stand one at a time under a strip of their names; a long press opens the menu there.
 */
export default function BoardScreen(props: BoardScreenProps) {
  const locale = useLocale();
  const t = () => viewMessages.resolve([locale()]).t;
  const phone = usePhone();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const columnAt = (index: number) => props.board.columns[index];
  const movable = (card: BoardCard) => !!props.onMove && !card.locked && !props.moving?.has(card.id);

  // a pointer drag ends in a click on the card it started on: that click opens nothing
  let dropped = false;
  // the column a lifted card hovers over, for its gap
  const [over, setOver] = createSignal<{ card: string; column: number }>();
  const board = dnd.create<DragMeta, DropMeta, number>({
    activationDistance: 6,
    buildIntent: ({ over: target }) => target?.meta.column ?? null,
    onDragStart: ({ active, mode }) => {
      dropped = mode === "pointer";
      // the drag's picture is a copy of the card on the body, outside the page's v2 scope: it takes the scope, and the
      // lifted look of the mockup (`.lift`)
      const lifted = document.body.querySelector<HTMLElement>(':scope > .gb-card[aria-hidden="true"]');
      lifted?.classList.add("k2-ui", "gb-lift");
      // whole, as the mockup's lifted card, not see-through as the drag's copy comes
      if (lifted) lifted.style.opacity = "1";
      setOver({ card: active.meta.card.id, column: props.board.columns.findIndex((column) => column.key === active.meta.card.key) });
    },
    onDragOver: ({ active, intent }) => setOver(intent === null ? undefined : { card: active.meta.card.id, column: intent }),
    onCancel: () => setOver(undefined),
    onDrop: ({ active, intent }) => {
      setOver(undefined);
      const column = intent === null ? undefined : columnAt(intent);
      if (column && column.key !== active.meta.card.key) props.onMove?.(active.meta.card, column.key);
    },
    announcements: {
      dragStart: (active) => t().lifted({ title: active.meta.card.title }),
      dragOver: (_active, target) => {
        const column = target ? columnAt(target.meta.column) : undefined;
        return column ? t().overColumn({ column: column.label }) : "";
      },
      drop: (active, target) => {
        const column = target ? columnAt(target.meta.column) : undefined;
        return column && column.key !== active.meta.card.key
          ? t().dropped({ title: active.meta.card.title, column: column.label })
          : t().notMoved({ title: active.meta.card.title });
      },
      cancel: (active) => t().cancelled({ title: active.meta.card.title }),
    },
  });
  onCleanup(() => board.destroy());

  /**
   * Where a lifted card would stand in another column, as the base orders it (`moved`): before the first card it comes
   * before, else after the last; -1 in its own column and where it hovers over none.
   */
  const gapAt = (column: BoardColumn, index: number) => {
    const lifted = over();
    if (!lifted || lifted.column !== index) return -1;
    const card = props.board.columns.flatMap((entry) => entry.cards).find((entry) => entry.id === lifted.card);
    if (!card || card.key === column.key) return -1;
    const at = column.cards.findIndex((shown) => before(card, shown, props.direction));
    return at < 0 ? column.cards.length : at;
  };

  const menu = (card: BoardCard): MenuEntry[] =>
    movable(card)
      ? [
          {
            // on the phone the sheet's head says it, with the card, over the choice
            title: phone() ? "" : t().changeField({ field: props.field }),
            choice: String(props.board.columns.findIndex((column) => column.key === card.key)),
            onChoose: (value) => {
              const column = columnAt(Number(value));
              if (column && column.key !== card.key) props.onMove?.(card, column.key);
            },
            items: props.board.columns.map((column, index) => ({
              label: column.label,
              value: String(index),
              color: column.color,
              meta: number(column.count),
            })),
          },
        ]
      : [];

  // the phone: one column at a time; the strip names the one that shows and leads to the others
  let scroller: HTMLDivElement | undefined;
  let strip: HTMLDivElement | undefined;
  const [shown, setShown] = createSignal(0);
  const [fade, setFade] = createSignal(false);
  const measure = () => {
    if (!scroller) return;
    setFade(scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1);
    const first = scroller.querySelector<HTMLElement>(".gb-col");
    if (!first) return;
    const step = first.offsetWidth + Number.parseFloat(getComputedStyle(scroller).columnGap || "0");
    const index = Math.min(props.board.columns.length - 1, Math.max(0, Math.round(scroller.scrollLeft / step)));
    if (index === shown()) return;
    setShown(index);
    strip?.querySelector<HTMLElement>(`[data-column="${index}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const showColumn = (index: number) =>
    scroller?.querySelectorAll<HTMLElement>(".gb-col")[index]?.scrollIntoView({ block: "nearest", inline: "start", behavior: "smooth" });
  onMount(() => {
    measure();
    const resize = new ResizeObserver(measure);
    if (scroller) resize.observe(scroller);
    onCleanup(() => resize.disconnect());
  });

  return (
    <div class="gb-wrap" data-port="">
      <div class="gb-strip" ref={strip} role="tablist" aria-label={t().columnsOf({ field: props.field })}>
        <For each={props.board.columns}>
          {(column, index) => (
            <button
              type="button"
              role="tab"
              data-column={index()}
              aria-selected={shown() === index()}
              classList={{ "gb-on": shown() === index() }}
              data-tone={column.tone}
              title={column.label}
              onClick={() => showColumn(index())}
            >
              <span class="gb-dot" aria-hidden="true" />
              <span class="gb-chip-name">{column.label}</span>
              <em>{number(column.count)}</em>
            </button>
          )}
        </For>
      </div>
      <div class="gb-board" ref={scroller} role="group" aria-label={props.label} data-fade={fade() ? "" : undefined} onScroll={measure}>
        <For each={props.board.columns}>
          {(column, index) => (
            <section
              class="gb-col"
              aria-label={column.label}
              ref={(element) =>
                board.droppable(element, () => ({ id: `column:${keyOf(column)}`, meta: { column: index() }, disabled: !props.onMove }))
              }
            >
              <div class="gb-colh" classList={{ "gb-none": column.key === null }} data-tone={column.tone}>
                <span class="gb-dot" aria-hidden="true" />
                <span class="gb-cn" title={column.label}>
                  {column.label}
                </span>
                <em>{number(column.count)}</em>
                <Show when={props.sum(column)}>{(sum) => <span class="gb-sum">{sum()}</span>}</Show>
                <Show when={props.newIn?.(column)}>
                  {(href) => (
                    <a
                      class="gb-add"
                      href={href()}
                      aria-label={t().addIn({ column: column.label })}
                      title={t().addIn({ column: column.label })}
                    >
                      <Icon name="plus" />
                    </a>
                  )}
                </Show>
              </div>
              <For each={column.cards}>
                {(card, at) => (
                  <>
                    <Show when={gapAt(column, index()) === at()}>
                      <div class="gb-slot" aria-hidden="true" />
                    </Show>
                    <Menu.Context
                      items={menu(card)}
                      disabled={!movable(card)}
                      title={t().changeField({ field: props.field })}
                      label={card.title}
                    >
                      <article
                        class="gb-card"
                        data-gb-card=""
                        data-locked={card.locked ? "" : undefined}
                        data-movable={movable(card) && !phone() ? "" : undefined}
                        aria-busy={props.moving?.has(card.id) ? "true" : undefined}
                        classList={{ "gb-pick": props.marked === card.id }}
                        ref={(element) => {
                          board.draggable(element, () => ({
                            id: `card:${card.id}`,
                            meta: { card },
                            disabled: !movable(card) || phone(),
                            focusable: false,
                            handleSelector: "[data-gb-card]",
                          }));
                          // the click a pointer drag ends with opens nothing: caught before it reaches the title's link
                          element.addEventListener(
                            "click",
                            (event) => {
                              if (!dropped) return;
                              dropped = false;
                              event.preventDefault();
                              event.stopPropagation();
                            },
                            true,
                          );
                        }}
                        onPointerDown={() => {
                          dropped = false;
                        }}
                      >
                        <a
                          class="gb-kt"
                          href={card.href}
                          aria-describedby={movable(card) && !phone() ? "gb-card-help" : undefined}
                          // Enter opens the record; the keys move it only once Space lifted it
                          on:keydown={(event) => {
                            if (event.key === "Enter" && !board.isDragging()) event.stopPropagation();
                          }}
                        >
                          {card.title}
                        </a>
                        <div class="gb-km">
                          <For each={card.parts}>
                            {(part) =>
                              part.kind === "date" ? (
                                <>
                                  <Icon name="calendar" />
                                  <span>{part.text}</span>
                                </>
                              ) : (
                                <span class={part.kind === "number" ? "gb-num" : "gb-x"}>{part.text}</span>
                              )
                            }
                          </For>
                          <Show when={card.locked || card.person !== undefined}>
                            <span class="gb-end">
                              <Show when={card.locked}>
                                <span class="gb-lock" title={t().finalised} role="img" aria-label={t().finalised}>
                                  <Icon name="lock" />
                                </span>
                              </Show>
                              <Show when={card.person !== undefined}>
                                <Show when={card.person} fallback={<span class="gb-nobody" role="img" aria-label={t().nobody} />}>
                                  {(name) => <Avatar name={name()} />}
                                </Show>
                              </Show>
                            </span>
                          </Show>
                        </div>
                      </article>
                    </Menu.Context>
                  </>
                )}
              </For>
              <Show when={column.cards.length > 0 && gapAt(column, index()) === column.cards.length}>
                <div class="gb-slot" aria-hidden="true" />
              </Show>
              <Show when={column.cards.length === 0}>
                <Show
                  when={gapAt(column, index()) === 0}
                  fallback={
                    <Show when={column.count === 0}>
                      <div class="gb-empty">
                        <Empty quiet text={t().emptyColumn} />
                      </div>
                    </Show>
                  }
                >
                  <div class="gb-slot" aria-hidden="true" />
                </Show>
              </Show>
              <Show when={column.next && column.count > column.cards.length}>
                <button
                  type="button"
                  class="gb-more"
                  disabled={props.loading.has(keyOf(column))}
                  aria-busy={props.loading.has(keyOf(column)) ? "true" : undefined}
                  onClick={() => props.onMore(column)}
                >
                  {t().columnMore({ count: number(column.count - column.cards.length) })}
                </button>
              </Show>
            </section>
          )}
        </For>
      </div>
      <Show when={props.onMove}>
        <p id="gb-card-help" hidden>
          {t().cardHelp}
        </p>
      </Show>
    </div>
  );
}
