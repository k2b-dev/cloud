import { createComputed, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, useContext } from "solid-js";
import { useLocale } from "../intl/locale";
import { BarsCount, BarsFailed, barsChars, barsNumber, barsRoom } from "./bars-count";
import { Button } from "./button";
import { Menu, type MenuEntry, type MenuItem } from "./menu";
import { PaneFloatContext, type StatusSelection } from "./pane-float";
import { useSelectionMessages } from "./selection-messages";
import { pinInView } from "./selection-pin";

/** One deed on what is chosen. */
export type SelectionAction = {
  /**
   * The words, such as "Move". They stay its name where the bar shows only its symbol or cuts them, and stand in "…".
   */
  label: string;
  /** A Tabler icon name without the `ti-` prefix: every action but the `primary` one is its symbol. */
  icon: string;
  /**
   * The main action, if any: blue words beside its sign, also on the phone, and it never goes into "…". Where the words
   * have no room they are cut with an ellipsis; they stay its name and its tip. Every other action is its sign, named by
   * its tip.
   */
  primary?: boolean;
  /**
   * Deletes, removes or revokes: red in the bar, in "…" and in the pane's `StatusRow`. Ask with `Dialog.confirm`
   * first.
   */
  danger?: boolean;
  onClick: () => void;
  /** The action cannot be taken for what is chosen now: dimmed, not pressable. Say why in `reason`. */
  disabled?: boolean;
  /**
   * With `disabled`: why the action cannot be taken now, such as "An entry is locked", as `Action reason`. The button
   * then keeps the focus: a press does nothing and shows the reason as its tip, as hover and the keyboard's focus do,
   * and assistive technology hears it as the description. In "…" the reason stands under the entry's words.
   */
  reason?: string;
  /** The deed runs: its symbol turns, every other part of the bar rests. */
  busy?: boolean;
};

export type SelectionBarProps = {
  /** How many entries are chosen. With none the bar is not there; its room at the end of the list stays. */
  count: number;
  /**
   * The whole list, where the server knows its number and runs the deeds on all of it: while the loaded entries are
   * all chosen (`selected` false) the bar offers "Select all 312"; once taken (`selected`) it says "All 312 selected". Leave it out where the server cannot act on the whole list.
   */
  all?: { total: number; selected: boolean; onSelect: () => void };
  /**
   * The deeds on what is chosen, in their order; at most one `primary`. What has no room goes into "…" from the end,
   * never the `primary` one.
   */
  actions: readonly SelectionAction[];
  /**
   * The rare deeds, always in "…" after the actions that had no room. A deed that destroys stands best here, where
   * `danger` is red, and asks first (`Dialog.confirm`).
   */
  more?: readonly MenuEntry[];
  /** Clears what is chosen: "Clear" and Escape. */
  onClear: () => void;
  /** A deed that failed: its title and reason stay in the bar with "Try again", and what is chosen stays. */
  failure?: { title: string; reason: string; onRetry: () => void };
};

/** Why an action rests by itself; while another deed runs every action rests, and that is no reason of its own. */
const reasonOf = (action: SelectionAction) => (action.disabled ? action.reason : undefined);

/** What Escape belongs to before the selection: an open dialog, menu or list, or a control that holds something open. */
const ownedEscape = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-expanded="true"]';
/** The views and filters of a list, which rest only during the action itself. */
const resting = '.k2-tabs, .k2-fbar, .k2-order, [data-k2-part="StatusRow"]:not([data-selecting]) > .k2-bar-end';

/**
 * A part that rests while entries are chosen, held by every bar that rests it: the views of a workspace's head can be
 * shared by the bars of panes side by side. The count stands on the part, so bars of other islands (their own copy of
 * the library) share it, and the part's own `inert` from before comes back when the last bar lets go.
 */
const rest = (part: HTMLElement) => {
  const held = Number(part.getAttribute("data-k2-resting") || "0");
  if (held === 0) {
    if (part.inert) part.setAttribute("data-k2-resting-inert", "");
    part.inert = true;
  }
  part.setAttribute("data-k2-resting", String(held + 1));
};
const wake = (part: HTMLElement) => {
  const held = Number(part.getAttribute("data-k2-resting") || "0");
  if (held > 1) return part.setAttribute("data-k2-resting", String(held - 1));
  part.inert = part.hasAttribute("data-k2-resting-inert");
  part.removeAttribute("data-k2-resting");
  part.removeAttribute("data-k2-resting-inert");
};

/**
 * The floating bar of what is chosen in a list or table: the number, the deeds on it, "…" and the × that clears (also
 * Escape), a small white pill at the bottom of its pane in the middle, as the `UnsavedBar`; on the phone above the safe
 * area and the keyboard, in place of the floating main action. Where the list's column does not scroll by itself (on
 * the phone, a column that wraps under the list such as `Pane side`, a list in a scrolling column), the bar stays at
 * the bottom of what is visible while entries are chosen, also once the list is scrolled out of view, above any other
 * floating bar there. Put it last
 * in the `Pane` of the list, also while nothing is chosen: the room of the bar stays at the end of the list, so the
 * last entry stands above it scrolled to the end and nothing moves when it comes.
 *
 * - The bar measures its pane. What has no room gives way in this order: the other actions go into "…" from the end,
 *   before the rare deeds (`more`), then "Select all", then the words of the main action are cut with an ellipsis. The
 *   number, the main action and the way out never go. The number also stays where the words of the main action hold it:
 *   free text cannot tell it apart from "Day 3".
 * - Views and filters stay available until an action starts. Its owner resets selection when the result changes.
 * - One floating bar at a time: while the pane's `UnsavedBar` shows, what is chosen stands in the pane's `StatusRow`.
 * - A toolbar with one Tab stop: the arrows, Home and End move in it. The count is said politely. Escape belongs to an
 *   open menu or question first, then it clears; the focus goes back to where it came from, such as a row's box.
 */
export const SelectionBar = (props: SelectionBarProps) => {
  const t = useSelectionMessages();
  const locale = useLocale();
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const float = useContext(PaneFloatContext);
  const yielded = () => float?.unsaved() === true;
  // what its presses, Escape and its measuring read, read in the bar's own scope: a click, a key or a frame reads it
  // outside any owner, where an app's condition (`all={chosen() ? { … } : undefined}`) would make a memo on every read
  // that is never disposed
  const chosen = createMemo(() => props.count);
  const failed = createMemo(() => props.failure);
  const on = () => chosen() > 0 && !yielded();
  const all = createMemo(() => props.all);
  const actions = createMemo(() => props.actions);
  const onClear = createMemo(() => props.onClear);
  const busy = () => actions().some((action) => action.busy);
  const count = () => (props.all?.selected ? t().all({ count: number(props.all.total) }) : t().chosen({ count: number(props.count) }));
  const shownNumber = () => barsNumber(props.all?.selected ? props.all.total : props.count, locale());

  // what has no room in the bar and stands in "…": actions by their place, and "Select all" (measured below)
  const [away, setAway] = createSignal<{ actions: ReadonlySet<number>; all: boolean }>({ actions: new Set(), all: false });
  const offered = () => props.all !== undefined && !props.all.selected && !props.failure;
  const menu = createMemo((): MenuEntry[] => {
    const folded: MenuItem[] = props.failure
      ? []
      : props.actions
          .filter((_, index) => away().actions.has(index))
          .map((action) => ({
            label: action.label,
            icon: action.icon,
            danger: action.danger,
            disabled: action.disabled || busy(),
            description: reasonOf(action),
            onClick: action.onClick,
          }));
    if (away().all && offered())
      folded.unshift({
        label: t().selectAll({ count: number(props.all?.total ?? 0) }),
        icon: "checks",
        disabled: busy(),
        onClick: () => all()?.onSelect(),
      });
    const rare = props.more ?? [];
    return [...folded, ...(folded.length && rare.length ? ["separator" as const] : []), ...rare];
  });

  let bar: HTMLDivElement | undefined;
  /** Where the focus was before the bar: a row's box, the head's box; it goes back there when the selection clears. */
  let before: HTMLElement | undefined;
  const clear = () => {
    if (busy()) return;
    const held = bar?.contains(document.activeElement) === true || document.activeElement === document.body;
    onClear()();
    if (held) queueMicrotask(() => before?.isConnected && before.focus());
  };

  // What is chosen, for the status row to show while the pane's UnsavedBar shows (the row decides). Offered as the bar
  // is made, also on the server, so the server's picture is the live one.
  createComputed(() => {
    if (!float || props.count === 0) return;
    onCleanup(
      float.offer(
        (): StatusSelection => ({
          count: count(),
          actions: [
            ...props.actions.map((action) => ({
              ...action,
              disabled: action.disabled || (busy() && !action.busy),
              reason: reasonOf(action),
            })),
            ...(props.more?.length ? [{ label: t().more, icon: "dots", items: props.more }] : []),
          ],
          clear: { label: t().clearSelection, onClick: clear, disabled: busy() },
          // an entry of the row's "…" is made from its button, which holds no reason of its own
          menu: (folded) =>
            folded.map((entry) => {
              const action = props.actions.find((each) => each.label === entry.label);
              return action ? { ...entry, description: reasonOf(action) } : entry;
            }),
        }),
      ),
    );
  });

  onMount(() => {
    if (!bar) return;
    const own = bar;
    const pane = own.closest<HTMLElement>(".k2-pane") ?? own.parentElement ?? own;
    // the room around the bar follows its real height, a failure's reason included
    onCleanup(barsRoom(own));

    // keep an in-flight action on its original result
    createEffect(() => {
      if (!on() || !busy()) return;
      // The list's own pane, and outward the panes it stands in (a split in a column with its filters, as Files) up to
      // the workspace's head, as long as the column is no detail: a detail's views do not change what is chosen.
      const scopes: (Element | null)[] = [];
      for (let column: Element | null = pane; column; ) {
        scopes.push(column.querySelector(':scope > [data-slot="head"]'), column.querySelector(':scope > [data-slot="status"]'));
        if (column.hasAttribute("data-detail")) break;
        let up: Element | null = column.parentElement;
        if (up?.classList.contains("k2-split")) up = up.parentElement;
        if (up?.classList.contains("k2-ws-main")) {
          scopes.push(up.querySelector(':scope > [data-slot="head"]'));
          break;
        }
        column = up?.classList.contains("k2-scroll") ? up.parentElement : null;
      }
      const parts = scopes.flatMap((scope) => (scope ? [...scope.querySelectorAll<HTMLElement>(resting)] : []));
      for (const part of parts) rest(part);
      onCleanup(() => {
        for (const part of parts) wake(part);
      });
    });

    // the bar stays in view where the list does not scroll by itself
    onCleanup(pinInView(own));

    // The bar measures its pane: with every action at its whole width, which fit beside the count and the way out.
    const fit = () => {
      // until the first fit (the server's picture, a page not yet alive) v2.css shows only the actions whose whole
      // width has room
      own.setAttribute("data-k2-fitted", "");
      // measured: its actions may now take the focus (until then those without room stood out of sight)
      own.querySelector(":scope > .k2-selbar-acts")?.removeAttribute("inert");
      if (!on() || failed()) return setAway({ actions: new Set(), all: false });
      own.setAttribute("data-k2-measuring", "");
      const items = [...own.querySelectorAll<HTMLElement>(":scope > .k2-selbar-acts > .k2-selbar-item")];
      const style = getComputedStyle(own);
      const gap = Number.parseFloat(style.columnGap);
      const widths = items.map((item) => item.getBoundingClientRect().width + gap);
      const whole = own.getBoundingClientRect().width;
      const selectAll = own.querySelector(":scope > .k2-selbar-all");
      const more = own.querySelector(":scope > .k2-selbar-more") ? 0 : Number.parseFloat(style.getPropertyValue("--k2-bars-control")) + gap;
      own.removeAttribute("data-k2-measuring");
      // 12 px from the pane's edges, as the UnsavedBar
      const room = pane.clientWidth - 24 - (Number.parseFloat(getComputedStyle(own).getPropertyValue("--k2-nav-room")) || 0);
      const folded = new Set<number>();
      let need = whole;
      const giveWay = (width: number) => {
        need -= width;
        // the first to go brings "…" with it
        need += folded.size === 0 ? more : 0;
      };
      for (let index = items.length - 1; index >= 0 && need > room + 0.5; index -= 1) {
        if (items[index]!.hasAttribute("data-primary")) continue;
        giveWay(widths[index]!);
        folded.add(index);
      }
      // then "Select all"; what is still too wide, the stylesheet takes from the main action's words
      const foldAll = selectAll !== null && need > room + 0.5;
      setAway({ actions: folded, all: foldAll });
    };
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    const sizes = new ResizeObserver(later);
    sizes.observe(pane);
    onCleanup(() => {
      sizes.disconnect();
      cancelAnimationFrame(frame);
    });
    createEffect(() => {
      // a new selection, other actions, a failure or other words: measure again
      on();
      props.actions.length;
      props.failure;
      props.all?.selected;
      for (const action of props.actions) action.label;
      untrack(later);
    });

    // one Tab stop: the arrows, Home and End move in the bar
    const stops = () =>
      [...own.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]")].filter((item) => item.getClientRects().length > 0);
    let stop: HTMLElement | undefined;
    const rove = () => {
      const items = stops();
      if (!stop || !items.includes(stop)) stop = items[0];
      for (const item of items) item.tabIndex = item === stop ? 0 : -1;
    };
    const watch = new MutationObserver(rove);
    watch.observe(own, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "data-folded", "hidden"] });
    rove();
    onCleanup(() => watch.disconnect());
    own.addEventListener("focusin", (event) => {
      if (event.target instanceof HTMLElement && stops().includes(event.target)) {
        stop = event.target;
        rove();
      }
    });
    own.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest(ownedEscape) && event.target.closest(".k2-selbar") !== own) return;
      const items = stops();
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (at < 0) return;
      const rtl = getComputedStyle(own).direction === "rtl";
      const step = (event.key === "ArrowRight") !== rtl ? 1 : -1;
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (at + step + items.length) % items.length;
      event.preventDefault();
      stop = items[next];
      rove();
      stop?.focus();
    });

    // where the focus comes from, and Escape
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !own.contains(event.target) && pane.contains(event.target)) before = event.target;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !on()) return;
      const target = event.target;
      if (target instanceof Element && target !== document.body && (!pane.contains(target) || target.closest(ownedEscape))) return;
      event.preventDefault();
      clear();
    };
    document.addEventListener("focusin", remember);
    document.addEventListener("keydown", escape);
    onCleanup(() => {
      document.removeEventListener("focusin", remember);
      document.removeEventListener("keydown", escape);
    });
  });

  return (
    <div
      ref={bar}
      class="k2-selbar"
      data-k2-part="SelectionBar"
      role="toolbar"
      aria-label={t().region}
      data-on={on() ? "" : undefined}
      data-failed={props.failure ? "" : undefined}
      style={barsChars(shownNumber())}
      inert={!on()}
    >
      {/* fills the frame a pinned bar is fixed in (selection-pin.ts) */}
      <span class="k2-selbar-origin" aria-hidden="true" />
      <Show
        when={props.failure}
        fallback={
          // the eye reads the number, assistive technology the whole of "5 selected"
          <span class="k2-selbar-count" aria-live="polite" aria-atomic="true">
            <BarsCount value={shownNumber()} hidden />
            <span class="k2-hidden-text">{count()}</span>
          </span>
        }
      >
        {(failure) => (
          <span class="k2-selbar-fail" role="alert">
            <BarsFailed />
            <span class="k2-selbar-why">
              <b>{failure().title}</b>
              <span class="k2-selbar-colon">: </span>
              <span class="k2-selbar-reason">{failure().reason}</span>
            </span>
          </span>
        )}
      </Show>
      <Show when={offered()}>
        <span class="k2-selbar-all" data-folded={away().all ? "" : undefined}>
          <Button variant="text" disabled={busy()} onClick={() => all()?.onSelect()}>
            {t().selectAll({ count: number(props.all?.total ?? 0) })}
          </Button>
        </span>
      </Show>
      {/* until the first fit none of its actions takes the focus: one that wrapped out of sight would be reached */}
      <span class="k2-selbar-acts" inert>
        <Show
          when={props.failure}
          fallback={
            <For each={props.actions}>
              {(action, index) => (
                <span
                  class="k2-selbar-item"
                  data-primary={action.primary ? "" : undefined}
                  data-folded={away().actions.has(index()) ? "" : undefined}
                >
                  <Button
                    variant={action.primary ? "primary" : "ghost"}
                    icon={action.icon}
                    label={action.label}
                    tip={action.label}
                    disabled={action.disabled || (busy() && !action.busy)}
                    reason={reasonOf(action)}
                    danger={action.danger}
                    busy={action.busy}
                    onClick={() => action.onClick()}
                  >
                    {action.label}
                  </Button>
                </span>
              )}
            </For>
          }
        >
          {(failure) => (
            <span class="k2-selbar-item">
              <Button variant="primary" icon="refresh" label={t().retry} tip={t().retry} onClick={() => failure().onRetry()}>
                {t().retry}
              </Button>
            </span>
          )}
        </Show>
      </span>
      <Show when={menu().length > 0}>
        <span class="k2-selbar-more">
          <Menu label={t().more} items={menu()} disabled={busy()} />
        </span>
      </Show>
      <span>
        <Button variant="ghost" icon="x" label={t().clearSelection} tip={t().clearTip} disabled={busy()} onClick={clear} />
      </span>
    </div>
  );
};
