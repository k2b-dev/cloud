import { createEffect, createMemo, createSignal, createUniqueId, type JSX, onCleanup, children as resolveChildren, Show } from "solid-js";
import { ActionButton } from "./button";
import { sumIds } from "./group-sums";
import { linkAlone } from "./link-alone";
import { Icon } from "./marks";
import { controlsOf, nameOf, uniqueName } from "./row-focus";
import { tipText } from "./tips";
import type { Action } from "./types";

/** A run of adjacent items. Count describes the whole group, including any pages still to load. */
export type TableGroup<Id extends string = string> = {
  key: string;
  /** A plain title toggles the group. A linked title keeps its own destination next to the toggle. */
  head: () => JSX.Element;
  count?: string;
  /** One text at the end of the head. Where a sum shows, it gives way to the sums. */
  meta?: string;
  /**
   * Sums of a `Table`, by the `id` of a column with text. Each stands below the figures of its column, aligned as they are,
   * and goes with that column: with its width, its place, and where the column is hidden. Give a finished text, or a
   * function for an element, as `cell` does; the table calculates nothing. The first column holds the name of the group and
   * shows no sum. The phone form and tiles have no columns and show `meta`.
   */
  sums?: { readonly [Column in Id]?: string | (() => JSX.Element) };
  /** One quiet action. It stands at the end, and after the name and the count in a group with `sums`. */
  action?: Action;
  /** Supply both to share the folded state across presentations. */
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
};

/** `folding`: whether the groups fold at all; a group that only heads its rows (`Table groupsFold`) is always open. */
export function createGroupFolds(folding: () => boolean = () => true) {
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  const collapsed = (group: TableGroup) => folding() && (group.collapsed ?? closed().has(group.key));
  const toggle = (group: TableGroup) => {
    const next = !collapsed(group);
    if (group.collapsed === undefined) {
      const updated = new Set(closed());
      if (next) updated.add(group.key);
      else updated.delete(group.key);
      setClosed(updated);
    }
    group.onCollapsedChange?.(next);
  };
  return { folding, collapsed, toggle };
}

// Sticky headings share one top edge. Keep their opaque surfaces there, but let the next heading push the
// previous title and its controls away together. Look up the mounted bands only when the rendered run changes.
export function watchGroupHeads(root: HTMLElement, grouped: () => boolean, drawn: () => unknown) {
  createEffect(() => {
    if (!grouped()) return;
    let bands: NodeListOf<HTMLElement>;
    let leaving: HTMLElement | undefined;
    // the words of a band and the sums beside them leave together
    const parts = (band: HTMLElement | undefined) => band?.querySelectorAll<HTMLElement>(".k2-group-row, .k2-group-sums") ?? [];
    const move = () => {
      let next: HTMLElement | undefined;
      let shift = 0;
      if (bands.length > 1) {
        const edge = bands[0]!.getBoundingClientRect().top;
        // All earlier heads are already covered. Even a long, unwindowed list needs only a binary search.
        let low = 0;
        let high = bands.length;
        while (high - low > 1) {
          const mid = (low + high) >>> 1;
          if (bands[mid]!.getBoundingClientRect().top <= edge) low = mid;
          else high = mid;
        }
        if (high < bands.length) {
          const band = bands[low]!;
          shift = bands[high]!.getBoundingClientRect().top - band.getBoundingClientRect().bottom;
          if (shift < 0) next = band;
        }
      }
      if (leaving !== next) for (const part of parts(leaving)) part.style.removeProperty("translate");
      leaving = next;
      for (const part of parts(next)) part.style.translate = `0 ${shift}px`;
    };
    createEffect(() => {
      drawn();
      bands = root.querySelectorAll(":scope > tr[data-group] > td, :scope > .k2-list > .k2-bar[data-group], :scope > .k2-tile-group");
      move();
    });
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(root)) move();
    };
    // The phone list can mount inside its own resize callback. Its first move happened above.
    // Reobserving the same box before that delivery finishes causes a resize loop in WebKit.
    const resize = new ResizeObserver(move);
    const frame = requestAnimationFrame(() => resize.observe(root));
    document.addEventListener("scroll", scroll, true);
    onCleanup(() => {
      document.removeEventListener("scroll", scroll, true);
      cancelAnimationFrame(frame);
      resize.disconnect();
      for (const part of parts(leaving)) part.style.removeProperty("translate");
    });
  });
}

// Sums that scroll sideways pass over the name of their group, also over a control in it. At the start of the way none
// stands over it, so the columns go back there when Tab reaches one that is covered.
function uncover(control: HTMLElement, band: HTMLElement) {
  const box = control.getBoundingClientRect();
  const covered = [...band.querySelectorAll(".k2-group-sum")].some((sum) => {
    const { left, right } = sum.getBoundingClientRect();
    if (left >= box.right || right <= box.left) return false;
    // not one that is itself under a column that stays
    const top = document.elementFromPoint(Math.min(right, box.right) - 1, box.top + box.height / 2);
    return sum.parentElement?.contains(top);
  });
  let area: HTMLElement | null = covered ? band : null;
  while (area && !area.scrollLeft) area = area.parentElement;
  if (area) area.scrollLeft = 0;
}

// Tab can reach a link or toggle in an earlier, fully covered sticky band. Reveal its own position in the
// list before the user acts on it. In a table the row is still in flow, on phones and tiles the band itself sticks.
function revealGroup(event: FocusEvent & { currentTarget: HTMLSpanElement }) {
  const row = event.currentTarget;
  const band = row.parentElement;
  if (!band || !(event.target instanceof HTMLElement) || !event.target.matches(":focus-visible")) return;
  uncover(event.target, band);
  const box = event.target.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  // pushed out by the next heading: by the script above, or in a wide table by its scroll timeline (v2.css)
  if (
    !getComputedStyle(row).translate.includes("-") &&
    (!hit?.closest("tr[data-group], .k2-bar[data-group], .k2-tile-group") || band.contains(hit))
  )
    return;
  const origin = band.closest("tr[data-group]") ?? band;
  // back in the flow for the scroll: `top` keeps the band under the search while it sticks, and would shift it here
  if (origin === band) Object.assign(band.style, { position: "relative", top: "0" });
  origin.scrollIntoView({ block: "start", inline: "nearest" });
  if (origin === band) for (const name of ["position", "top"]) band.style.removeProperty(name);
}

/** Shared by the table, its phone rows and the tile grid. Never put a link inside the button. */
export const TableGroupRow = (props: { group: TableGroup; folds: ReturnType<typeof createGroupFolds>; held?: boolean }) => {
  const id = createUniqueId();
  let label: HTMLSpanElement | undefined;
  let refocusing = false;
  // A new page or a changed count hands this row a new group, and a linked head is drawn anew. Keyboard focus on
  // a control of the head goes to the same control of the new drawing, without moving the list. The same control
  // has the same element, role, name and address, as the only one of the head; else the focus goes to none.
  const head = createMemo(() => {
    const box = label;
    const active = box && document.activeElement;
    if (box && active instanceof HTMLElement && box.contains(active)) {
      const name = nameOf(active);
      const href = active.getAttribute("href");
      const match = () =>
        uniqueName(
          controlsOf(box).filter((each) => each.getAttribute("href") === href),
          name,
        );
      if (match() === active)
        queueMicrotask(() => {
          if (document.activeElement !== document.body) return;
          refocusing = true;
          match()?.focus({ preventScroll: true });
          refocusing = false;
        });
    }
    return props.group.head();
  });
  const words = resolveChildren(head);
  // asked of the resolved words: an empty `Inline` is "" on the server and a function in the browser, so the head itself
  // would stand in the button on one side and beside it on the other. Nothing at all is no name for the button.
  const plain = () => typeof words() === "number" || (typeof words() === "string" && words() !== "");
  const collapsed = () => props.folds.collapsed(props.group);
  const summary = () => props.group.meta !== props.group.count && props.group.meta;
  const summed = createMemo(() => sumIds(props.group).length > 0);
  const action = () => <Show when={props.group.action}>{(action) => <ActionButton action={action()} variant="text" />}</Show>;
  return (
    <span
      class="k2-group-row"
      data-summary={summary() ? "" : undefined}
      data-held={props.held ? "" : undefined}
      inert={props.held}
      // the person may have scrolled on since they put the focus there: getting it back does not bring them back
      onFocusIn={(event) => refocusing || revealGroup(event)}
    >
      <Show when={props.folds.folding()}>
        <button
          type="button"
          class="k2-group-toggle"
          aria-expanded={!collapsed()}
          aria-labelledby={plain() ? undefined : id}
          // the name in full while it is cut, also one that stands beside the button (pair-hint.ts)
          data-k2-tip={tipText()}
          onClick={() => props.folds.toggle(props.group)}
        >
          <Icon name={collapsed() ? "chevron-right" : "chevron-down"} />
          <Show when={plain()}>
            <span class="k2-group-label">{words()}</span>
          </Show>
        </button>
      </Show>
      <Show when={!plain() || !props.folds.folding()}>
        <span class="k2-group-label" id={id} ref={label} data-k2-tip={tipText()} data-link-alone={linkAlone(words())}>
          {words()}
        </span>
      </Show>
      <Show when={props.group.count}>
        <span class="k2-group-row-count">{props.group.count}</span>
      </Show>
      <Show when={summed()}>{action()}</Show>
      <Show when={summary()}>
        <span class="k2-group-row-meta">{summary()}</span>
      </Show>
      <Show when={!summed()}>{action()}</Show>
      <Show when={props.held}>
        <span class="k2-skel" data-over="" aria-hidden="true" />
      </Show>
    </span>
  );
};
