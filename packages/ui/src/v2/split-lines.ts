import { boxesOf, columnBeside, lineOf, pairable, seamPane } from "./seam-pane";

/** A grip that answers the pointer and the keys (`attachWorkspace`). */
export type HeldGrip = {
  /** The column it moves and the two beside its line, as they stood when it came alive; none before that. */
  readonly columns: readonly (HTMLElement | undefined)[] | undefined;
  /** Binds it to the columns that stand beside its line now; a drag ends, and its width stays. */
  again: () => void;
};

type Line = {
  seam: HTMLElement;
  grip: HTMLElement;
  /** What the grip stands for: the column it moves, the columns beside the line, and what it says of that one. */
  key?: readonly unknown[];
  /** Answers from the first time the grip stands in its line. */
  held?: HeldGrip;
};

/** A grip as `Pane.Split` draws it, for a line whose column the server did not know. */
const newGrip = () => {
  const grip = document.createElement("span");
  grip.className = "k2-grip";
  grip.dataset.k2Grip = "";
  grip.setAttribute("role", "separator");
  grip.tabIndex = 0;
  grip.setAttribute("aria-orientation", "vertical");
  return grip;
};

/** What a grip says of the column it moves, as the grip of `Pane.Split` does (layout.tsx). */
const wordsOf = (seam: Element, pane: HTMLElement) => {
  const pair = pairable(columnBeside(seam, "before")) && pairable(columnBeside(seam, "after"));
  const min = Number.parseFloat(pane.style.getPropertyValue("--k2-pane-min")) || 0;
  return {
    "aria-label": pane.getAttribute("aria-label") ?? "Column",
    "aria-valuemin": String(min + (pair ? lineOf(pane) : 0)),
    "data-reset": pane.dataset.k2WidthDefault ?? "",
  };
};

/**
 * Keeps the grips of a split of the server's page on the columns beside their lines, where islands draw some of them: a
 * column comes alive later than its line, is drawn anew, loads first or is empty for a while. A line has a grip exactly
 * while a column beside it can move: one that comes later brings the grip, and a line with nothing to move has none and
 * is no Tab stop. A new column ends a drag of the one before; the width belongs to the place and stays (`standAtPlace`).
 *
 * It all happens in the turn in which an island draws, before the browser paints, so nothing flashes.
 */
export const followLines = (split: HTMLElement, hold: (grip: HTMLElement) => HeldGrip): (() => void) => {
  const lines = [...split.querySelectorAll<HTMLElement>(":scope > .k2-seam")].map(
    (seam): Line => ({ seam, grip: seam.querySelector<HTMLElement>(":scope > [data-k2-grip]") ?? newGrip() }),
  );
  const look = () => {
    for (const line of lines) {
      const { seam, grip } = line;
      const pane = seamPane(seam);
      const words = pane && wordsOf(seam, pane);
      const columns = [pane, columnBeside(seam, "before"), columnBeside(seam, "after")];
      const key = words ? [...columns, ...Object.values(words)] : [];
      // a grip that came alive before this file was there keeps its drag while its columns are the same
      if (grip.isConnected) line.held ??= hold(grip);
      const bound = line.key ? undefined : line.held?.columns;
      const before = bound && words ? [...bound, ...Object.values(words)] : line.key;
      line.key = key;
      if (before?.length === key.length && key.every((part, index) => part === before[index])) continue;
      if (!pane || !words) {
        grip.remove();
        seam.setAttribute("aria-hidden", "true");
      } else {
        for (const [name, value] of Object.entries(words)) grip.setAttribute(name, value);
        // the most it had beside the columns before; a grip that is alive measures it again
        grip.removeAttribute("aria-valuemax");
        if (!grip.isConnected) seam.append(grip);
        seam.removeAttribute("aria-hidden");
        line.held ??= hold(grip);
      }
      line.held?.again();
    }
  };
  // a column that is shown or hidden changes its size from or to none
  const sizes = new ResizeObserver(look);
  const seen = new Set<Element>();
  const changes = new MutationObserver(() => {
    look();
    watch();
  });
  const watch = () => {
    changes.disconnect();
    for (const place of split.children) if (place.matches("solid-island, solid-client")) changes.observe(place, { childList: true });
    const boxes = boxesOf(split).filter((box) => box.matches(".k2-pane"));
    for (const box of boxes) {
      changes.observe(box, { attributeFilter: ["data-width", "data-k2-width-default", "aria-label"] });
      if (!seen.has(box)) sizes.observe(box);
      seen.add(box);
    }
    for (const box of seen)
      if (!boxes.includes(box)) {
        sizes.unobserve(box);
        seen.delete(box);
      }
  };
  look();
  watch();
  return () => {
    changes.disconnect();
    sizes.disconnect();
  };
};
