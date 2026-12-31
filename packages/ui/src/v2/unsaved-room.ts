import { onCleanup } from "solid-js";

/**
 * What the `UnsavedBar` owes the page it floats over (v2.css draws the room at the end of the column):
 *
 * - The field with the focus stands whole above the bar: when the first change brings the bar over it, when it takes the
 *   focus, when it or the bar grows. Of a text longer than the window it is the line with the caret. The page moves by
 *   what the bar covers, in the frame the bar would cover it, and never under a pointer that is still pressed.
 * - Nothing jumps when the bar goes or gets lower. What of its room a person has scrolled into sight stays until they
 *   scroll away from it (`--k2-unsaved-rest`, `data-k2-unsaved-rest`), or the browser would pull the whole page down.
 * - The room goes on in the colour the page ends with (`--k2-unsaved-ground`), so no bare strip stands behind the bar.
 */

/** What a person writes in; a button or a link only follows the keyboard, never the pointer that pressed it. */
const fields = ".k2-field, input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const tables = ":scope > .k2-table-scroll:is([data-virtual], [data-grid])";
/** The room over the bar, as in v2.css. */
const over = 12;

const scrolls = (element: Element) => /auto|scroll/.test(getComputedStyle(element).overflowY);
const scrollerOf = (element: Element): Element => {
  for (let node: Element | null = element; node; node = node.parentElement) if (scrolls(node)) return node;
  return element.ownerDocument.documentElement;
};

/** The columns whose end keeps the bar's room: a table that scrolls itself, the columns of a split that is all the pane holds, or the pane's own. */
const endsOf = (column: HTMLElement): HTMLElement[] => {
  const own = [...column.querySelectorAll<HTMLElement>(tables)];
  if (column.hasAttribute("data-split-only"))
    own.push(...column.querySelectorAll<HTMLElement>(":scope > .k2-split > .k2-pane > .k2-scroll"));
  const found = own.filter((element) => element.getClientRects().length > 0 && scrolls(element));
  return found.length > 0 ? found : [column];
};

/** More than any bar needs, for the moment in which it leaves. */
const plenty = 320;
const keep = (end: HTMLElement, rest: number) => {
  end.style.setProperty("--k2-unsaved-rest", `${rest}px`);
  end.setAttribute("data-k2-unsaved-rest", "");
};
const letGo = (end: HTMLElement) => {
  end.style.removeProperty("--k2-unsaved-rest");
  end.removeAttribute("data-k2-unsaved-rest");
};
/** How far the room reaches beyond what the column holds. */
const roomOf = (end: HTMLElement) => {
  const style = getComputedStyle(end);
  return (
    Number.parseFloat(end.classList.contains("k2-table-scroll") ? style.paddingBottom : style.getPropertyValue("--k2-unsaved-end")) || 0
  );
};

/** Keeps of the held room only what is in sight, or was with the page scrolled to `top`; returns whether something is left. */
const trim = (end: HTMLElement, top = Number.POSITIVE_INFINITY): boolean => {
  const rest = Number.parseFloat(end.style.getPropertyValue("--k2-unsaved-rest"));
  if (!rest) {
    letGo(end);
    return false;
  }
  const scroller = scrollerOf(end);
  const content = Math.max(scroller.clientHeight, scroller.scrollHeight - roomOf(end));
  // a pixel more, for the fractions `scrollHeight` leaves out; a page pulled past its end asks for no more than it has
  const seen = Math.min(rest, Math.ceil(Math.min(top, scroller.scrollTop) + scroller.clientHeight - content) + 1);
  if (seen > 1) keep(end, seen);
  // nothing of it is in sight, or the stylesheet's own room is as large
  if (seen <= 1 || roomOf(end) > seen) letGo(end);
  return end.hasAttribute("data-k2-unsaved-rest");
};

const clear = /^(transparent|rgba\(.*, 0\))$/;
/** The colour the page ends with from edge to edge, such as the ground an app's own drawing stands on. */
const groundOf = (end: HTMLElement, bar: HTMLElement): string => {
  let ground = "";
  let bottom: number | undefined;
  for (let node: Element = end; ; ) {
    const last = [...node.children].findLast(
      (child) => child !== bar && child.getClientRects().length > 0 && !/absolute|fixed/.test(getComputedStyle(child).position),
    );
    const box = last?.getBoundingClientRect();
    bottom ??= box?.bottom;
    if (!last || !box || bottom === undefined || box.width < end.clientWidth - 1 || box.bottom < bottom - 1) return ground;
    const colour = getComputedStyle(last).backgroundColor;
    if (!clear.test(colour)) ground = colour;
    node = last;
  }
};

/** The line with the caret in a text field, in the window: measured in a copy of the field, since a browser does not say. */
const caretInText = (area: HTMLTextAreaElement): { top: number; bottom: number } => {
  const style = getComputedStyle(area);
  const copy = area.ownerDocument.createElement("div");
  copy.setAttribute("aria-hidden", "true");
  for (const name of [
    "font",
    "letter-spacing",
    "word-spacing",
    "line-height",
    "text-indent",
    "text-transform",
    "tab-size",
    "direction",
    "padding",
    "white-space",
    "word-break",
    "overflow-wrap",
  ])
    copy.style.setProperty(name, style.getPropertyValue(name));
  Object.assign(copy.style, {
    position: "fixed",
    top: "0",
    left: "0",
    visibility: "hidden",
    boxSizing: "border-box",
    width: `${area.clientWidth}px`,
  });
  const at = area.selectionDirection === "backward" ? area.selectionStart : area.selectionEnd;
  const caret = area.ownerDocument.createElement("span");
  // the rest of the word, so it wraps where the field wraps it
  caret.textContent = /^\S{1,200}/.exec(area.value.slice(at, at + 200))?.[0] ?? "\u200b";
  copy.append(area.value.slice(0, at), caret);
  area.ownerDocument.body.append(copy);
  const line = caret.getClientRects()[0] ?? caret.getBoundingClientRect();
  copy.remove();
  const top = area.getBoundingClientRect().top + area.clientTop - area.scrollTop;
  return { top: top + line.top, bottom: top + line.bottom };
};

const caretInRichText = (host: HTMLElement): { top: number; bottom: number } | undefined => {
  const selection = host.ownerDocument.getSelection();
  const node = selection?.focusNode;
  if (!selection || !node || !host.contains(node)) return undefined;
  const range = host.ownerDocument.createRange();
  range.setStart(node, selection.focusOffset);
  const line = range.getClientRects()[0];
  if (line && line.height > 0) return line;
  // an empty line has no box of its own: its element has
  return (
    node instanceof Element ? (node.children[selection.focusOffset]?.closest("div, p, li") ?? node) : node.parentElement
  )?.getBoundingClientRect();
};

const writes = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable);

/** The element that has the focus, or had it before a popover that opened at it. */
let focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
/** Whether a pointer is down: the page never moves under it. */
let pressed = false;
// from when a page that may show the bar has loaded this part: before the first change, whose field it asks for
document.addEventListener(
  "focusin",
  ({ target }) => {
    if (target instanceof HTMLElement && !target.closest("[popover]")) focused = target;
  },
  true,
);
for (const type of ["pointerdown", "pointerup", "pointercancel"] as const)
  document.addEventListener(
    type,
    () => {
      pressed = type === "pointerdown";
    },
    true,
  );

/**
 * Watches the page under a bar that shows, until the computation that calls it runs again or ends. What it returns is for
 * the moment before the bar leaves the page: its room stays while the page is measured without it. After that what of the
 * room is in sight stays until the person scrolls away from it.
 */
export const watchRoom = (bar: HTMLElement): (() => void) => {
  const place = bar.closest<HTMLElement>(".k2-scroll, .k2-dialog");
  const pane = place?.closest<HTMLElement>(".k2-pane");
  // in a dialog's foot the bar is docked and covers nothing
  if (!place?.classList.contains("k2-scroll") || !pane || typeof ResizeObserver === "undefined") return () => {};
  const column = place;
  const document = bar.ownerDocument;
  let ends: HTMLElement[] = [];

  const hold = () => {
    ends = endsOf(column);
    for (const end of ends) keep(end, plenty);
    // Laid out while the bar still stands: WebKit styles what a pane holds only after it has laid the pane out (it is a size
    // container), so a page that scrolls outside the pane would be shorter for a moment and be pulled down.
    bar.getBoundingClientRect();
  };
  const paint = () => {
    for (const end of ends) {
      const ground = groundOf(end, bar);
      if (ground) end.style.setProperty("--k2-unsaved-ground", ground);
      else end.style.removeProperty("--k2-unsaved-ground");
    }
  };
  /** The room this bar needs, before the stylesheet knows its height. */
  const needed = () => {
    const { position } = getComputedStyle(bar);
    if (position === "absolute") return Math.ceil(column.getBoundingClientRect().bottom - bar.getBoundingClientRect().top) + over;
    // above a fixed foot the page's room grows with it; in the column's flow it is its own room
    return position === "fixed" ? bar.offsetHeight : 0;
  };

  const reveal = () => {
    const active = document.activeElement;
    const field = active?.closest("[popover]") ? focused : active;
    if (!(field instanceof HTMLElement) || !field.isConnected || bar.contains(field) || !pane.contains(field)) return;
    if (!field.closest(fields) && !field.matches(":focus-visible")) return;
    const edge = bar.getBoundingClientRect().top;
    const scroller = scrollerOf(column.contains(field) ? (field.parentElement ?? column) : column);
    const view = Math.max(0, scroller.getBoundingClientRect().top) + (Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
    const fits = (box: { top: number; bottom: number }) => box.bottom - box.top <= edge - over - view;
    let from: Element | null = field.closest(".k2-field") ?? field;
    let box: { top: number; bottom: number } | undefined = from.getBoundingClientRect();
    if (box.bottom <= edge) return;
    if (!fits(box) && from !== field) {
      from = field;
      box = field.getBoundingClientRect();
    }
    if (fits(box)) from = from.parentElement;
    else box = field instanceof HTMLTextAreaElement ? caretInText(field) : writes(field) ? caretInRichText(field) : undefined;
    if (!box || box.bottom <= edge) return;
    let by = Math.ceil(box.bottom - (edge - over));
    for (let node = from; node && by > 0; node = node.parentElement) {
      if (node !== document.scrollingElement && !scrolls(node)) continue;
      const before = node.scrollTop;
      node.scrollBy({ top: by, behavior: "instant" });
      by -= Math.max(0, node.scrollTop - before);
    }
  };

  let frame = 0;
  let left = 0;
  /** Where the page stood when the bar came or changed its height, until the stylesheet knows that height. */
  let stood: Map<HTMLElement, number> | undefined;
  const next = () => {
    if (!pressed) reveal();
    left -= 1;
    if (left > 0) {
      frame = requestAnimationFrame(next);
      return;
    }
    frame = 0;
    // the stylesheet knows the bar's height now (`barsRoom` writes it in the next frame)
    // (somebody who has scrolled on since then sees the stylesheet's room)
    if (stood) for (const end of ends) trim(end, stood.get(end));
    stood = undefined;
  };
  /** In the next frame, before it is painted, and in the one after, when an editor has drawn its own change. */
  const soon = () => {
    left = 2;
    frame ||= requestAnimationFrame(next);
  };
  /** The bar came or has another height: the room is there at once, whatever the stylesheet knows. */
  const fit = () => {
    ends = endsOf(column);
    stood = new Map(ends.map((end) => [end, scrollerOf(end).scrollTop]));
    for (const end of ends) keep(end, Math.max(roomOf(end), needed()));
    paint();
    if (!pressed) reveal();
    soon();
  };
  const moved = (event: KeyboardEvent) => {
    if (/^(Arrow|Home|End|Page)/.test(event.key) && writes(focused)) soon();
  };
  const selected = () => {
    if (writes(focused)) soon();
  };
  // before the click, so a list or a calendar opens at the field's last place
  const released = () => {
    if (!pressed) reveal();
  };

  fit();
  const sizes = new ResizeObserver((entries) => {
    if (entries.some((entry) => entry.target === bar)) fit();
    else if (!pressed) reveal();
  });
  sizes.observe(bar, { box: "border-box" });
  sizes.observe(column);
  const themes = new MutationObserver(paint);
  for (const root of [document.documentElement, document.body]) themes.observe(root, { attributeFilter: ["class", "data-theme"] });
  let watched: HTMLElement | undefined;
  const follow = () => {
    const field = focused;
    if (field !== watched) {
      if (watched && watched !== column) sizes.unobserve(watched);
      watched = field && pane.contains(field) ? field : undefined;
      if (watched) sizes.observe(watched);
    }
    soon();
  };
  follow();
  pane.addEventListener("focusin", follow);
  pane.addEventListener("input", soon);
  pane.addEventListener("keydown", moved);
  pane.addEventListener("invalid", soon, true);
  document.addEventListener("selectionchange", selected);
  document.addEventListener("mouseup", released, true);
  document.addEventListener("pointerup", soon, true);

  onCleanup(() => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    themes.disconnect();
    pane.removeEventListener("focusin", follow);
    pane.removeEventListener("input", soon);
    pane.removeEventListener("keydown", moved);
    pane.removeEventListener("invalid", soon, true);
    document.removeEventListener("selectionchange", selected);
    document.removeEventListener("mouseup", released, true);
    document.removeEventListener("pointerup", soon, true);
    for (const end of ends) {
      const gone = () => {
        if (trim(end)) return false;
        end.style.removeProperty("--k2-unsaved-ground");
        return true;
      };
      if (gone()) continue;
      const scroller = scrollerOf(end);
      const away = () => {
        // a bar that has come back keeps the room itself
        if (pane.querySelector(".k2-unsaved") || gone()) scroller.removeEventListener("scroll", away);
      };
      scroller.addEventListener("scroll", away, { passive: true });
    }
  });
  return hold;
};
