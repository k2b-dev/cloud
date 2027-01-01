/**
 * The rows of a list during and after a press (presses.ts): they keep their places on the screen, and a press on the place of
 * a row that is gone means that row. Only the lists import this, so a page loads it with its first list.
 */
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { afterPress } from "../../internal/after-press";
import { CONTROLS, closest, inside, listen, type Place, POPUPS, paneOf, placesIn, recent, type Taken, taken } from "./presses";

/** Nobody sees a row that just came and presses it sooner than this, so such a press was meant for the one before. */
const SEEN_MS = 200;

/**
 * Where a list and its rows stood until they changed or moved: a press beside the shorter list was meant for it, and must not
 * close it. `chosen` says that it came with a choice.
 */
let left: { pane: HTMLElement; box: DOMRect; rows: Place[]; chosen: boolean; since: number } | undefined;
/** The lists on the page, the field of each, and what a press on one of their rows does. */
const lists = new Map<HTMLElement, { field?: Element; press: (event: PointerEvent) => void }>();

const listOf = (row: HTMLElement) => [...lists.keys()].find((list) => list.contains(row));

const missed = (x: number, y: number, target: Element | null, row: HTMLElement | undefined) => {
  if (!left || !recent(left.since) || !left.pane.isConnected || !inside(left.box, x, y)) return false;
  // Only a list that lies on the page closes with a press beside it. A control or a row of another list (`Lookup`) that it
  // covered counts as soon as a person can have seen it.
  if (!left.pane.contains(target)) return left.pane.matches(POPUPS) && (!(row || closest(target, CONTROLS)) || recent(left.since, SEEN_MS));
  const before = left.rows.find(({ box }) => inside(box, x, y));
  if (!row || before?.text === row.textContent || !recent(left.since, SEEN_MS)) return false;
  if (left.chosen) return true;
  if (!before) return false;
  // After typing, a row that is gone did not fit the text, so nobody meant it, nor one that moved to the chosen ones above
  // the results. One that moved up among them, because the text left out others, may be meant. A row that moved down
  // belongs to a text that the person took back.
  let above = row.previousElementSibling;
  while (above && above.textContent !== before.text) above = above.previousElementSibling;
  return !!above;
};

/** The list scrolls by as much as it moved, so its rows stay where the person saw them. */
const stay = () => {
  if (!taken?.list || !taken.row?.isConnected) return;
  const { list, row, box } = taken;
  const moved = row.getBoundingClientRect().top - box.top;
  if (Math.abs(moved) < 1) return;
  let pane: HTMLElement | null = row.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  // the list scrolls itself, or the popup around it does: never the page or a dialog
  if (!pane || !(list.contains(pane) || pane.contains(list)) || !pane.closest(POPUPS)) return;
  const to = pane.scrollTop + moved;
  const missing = to + pane.clientHeight - pane.scrollHeight;
  if (missing > 0) {
    // too short to scroll that far: room below its last row, within the height it has
    pane.style.maxHeight = `${pane.offsetHeight}px`;
    const last = list.lastElementChild ?? row;
    const rows = last.getBoundingClientRect().bottom - pane.getBoundingClientRect().top - pane.clientTop + pane.scrollTop;
    pane.style.paddingBottom = `${Math.max(0, Math.ceil(to + pane.clientHeight - rows))}px`;
  }
  pane.scrollTop = to;
  stayed = pane;
};
/** The pane that `stay` scrolled, until its rows change. */
let stayed: HTMLElement | undefined;
const settle = () => {
  if (!stayed) return;
  stayed.style.maxHeight = "";
  stayed.style.paddingBottom = "";
  stayed.scrollTop = 0;
  stayed = undefined;
};
/** Puts the rows back where they were. Where that cannot be, others stand in their places from now on. */
const look = () => {
  if (!taken?.list?.isConnected || !recent(taken.since)) return;
  for (const [pane, top] of taken.form) if (pane.scrollTop !== top) pane.scrollTop = top;
  if (!taken.row?.isConnected) return;
  stay();
  const { list, row, rows, pane } = taken;
  const before = rows.find((place) => place.row === row);
  if (!pane || !before || Math.abs(row.getBoundingClientRect().top - before.box.top) < 1) return;
  const since = performance.now();
  // nobody saw rows that stood for a moment only: the person still knows the places before those
  if (left?.chosen && recent(left.since, SEEN_MS)) left.since = since;
  else left = { pane: paneOf(list), box: pane, rows, chosen: true, since };
  taken.rows = placesIn(list);
  taken.pane = paneOf(list).getBoundingClientRect();
};
let next: ReturnType<typeof setTimeout> | undefined;
/** Looks again and again as long as a press can belong to the choice, so whatever moves the list, the time it did counts. */
const follow = () => {
  clearTimeout(next);
  look();
  if (taken?.list && recent(taken.since)) next = setTimeout(follow);
};

listen({
  look,
  missed,
  press: (row, event) => {
    const list = listOf(row);
    if (list) lists.get(list)?.press(event);
  },
  took: (row) => {
    const list = listOf(row);
    if (!list) return undefined;
    const pane = paneOf(list);
    const covers = pane.getBoundingClientRect();
    const field = lists.get(list)?.field;
    const form: Taken["form"] = [];
    if (field && covers.top < field.getBoundingClientRect().top && !pane.contains(field))
      for (let around = field.parentElement; around; around = around.parentElement) form.push([around, around.scrollTop]);
    return { list, rows: placesIn(list), pane: covers, form };
  },
  follow,
  forget: () => {
    left = undefined;
  },
});

export type Rows = {
  /** A press is on a row: the list keeps the rows it shows until the press is over. */
  held: Accessor<boolean>;
  /** The element with the rows, while it is on the page, and the field that a choice can make higher. */
  watch: (list: HTMLElement, field?: Element) => void;
  /** Other rows are about to stand in the list. */
  changing: () => void;
  /** A press on a row was the last thing the person did. */
  pressing: () => boolean;
};

/** The rows of one list. Call it in the component of the list, and `watch` in the `ref` of its element. */
export const watchRows = (): Rows => {
  const [held, setHeld] = createSignal(false);
  let shown: HTMLElement | undefined;
  let press: AbortController | undefined;
  const free = () => {
    press?.abort();
    setHeld(false);
  };
  onCleanup(free);
  return {
    held,
    watch: (list, field) => {
      shown = list;
      lists.set(list, {
        field,
        press: (event) => {
          press?.abort();
          press = afterPress(event, free);
          setHeld(true);
          for (const part of [field, paneOf(list)])
            if (part) moves.observe(part, { subtree: true, childList: true, attributeFilter: ["style"] });
        },
      });
      // The field gets its chip at once, and a popup outside it follows a frame later. Each is put right before anything
      // else happens on the page, so no press can begin on one row and end on another.
      const moves = new MutationObserver(() => {
        if (taken?.list === list) look();
      });
      onCleanup(() => {
        moves.disconnect();
        lists.delete(list);
        if (stayed && !stayed.isConnected) stayed = undefined;
        if (shown === list) free();
      });
    },
    pressing: () => !!shown && taken?.list === shown,
    changing: () => {
      if (!shown?.isConnected) return;
      const pane = paneOf(shown);
      const chosen = taken?.list === shown;
      left = { pane, box: pane.getBoundingClientRect(), rows: placesIn(shown), chosen, since: performance.now() };
      if (taken && chosen) taken.row = undefined;
      settle();
    },
  };
};
