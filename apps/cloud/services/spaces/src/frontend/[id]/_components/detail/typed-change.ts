import { onCleanup, onMount } from "solid-js";

/**
 * How the person left a field: they went on to something else on the page (`"on"`), or the item or the page goes with
 * the field (`"gone"`), so it can neither show a notice nor take another try.
 */
export type Leaving = "on" | "gone";

/**
 * The one rule for a field that saves when the person leaves it. The change is held here from the first key, as plain
 * data. Every way out takes it from here, so it is saved once, whichever comes first: the focus goes on (`left`), the
 * item closes or gives way to another one, or the page itself goes, by a link, a reload, the browser's way back or a
 * closed tab.
 *
 * `save` never runs while the field is being taken down. An editor that leaves the page loses its focus in the middle of
 * that, and a save changes state, which breaks the clean-up of the item: it then stays on the screen (#6800). `save`
 * reads what was held and its own signals, not the props, which are gone with the item.
 */
export const createTypedChange = <Change>(save: (change: Change, leaving: Leaving) => void) => {
  let held: { change: Change } | undefined;
  let closed = false;
  const settle = (leaving: Leaving) => {
    const last = held;
    held = undefined;
    if (last) save(last.change, leaving);
  };
  const left = () => queueMicrotask(() => settle(closed ? "gone" : "on"));
  onMount(() => {
    const leavePage = () => settle("gone");
    window.addEventListener("pagehide", leavePage);
    onCleanup(() => window.removeEventListener("pagehide", leavePage));
  });
  onCleanup(() => {
    closed = true;
    left();
  });
  return {
    /** What a save would send now. Call it with each change. */
    hold: (change: Change) => {
      held = { change };
    },
    holds: () => held !== undefined,
    /** The change was taken back or saved another way. */
    drop: () => {
      held = undefined;
    },
    /** The focus went on to something that does not belong to this change. */
    left,
    /** The field gives way to the same field of another item. */
    settle: () => settle("gone"),
  };
};
