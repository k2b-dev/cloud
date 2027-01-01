import { onCleanup } from "solid-js";
import { keyboardPlatform } from "../intl/shortcut";

/**
 * What the `UnsavedBar` owes the page it floats over (v2.css draws the room at the end of the column):
 *
 * - The field with the focus stands whole above the bar: when the first change brings the bar over it, when it takes the
 *   focus, while somebody writes. Of a text longer than the window it is the line with the caret. The page moves by
 *   what the bar covers, in the frame the bar would cover it, and never under a pointer that is still pressed.
 * - A field that somebody has scrolled under the bar stays there, whatever happens to the window or the bar, until they
 *   write again or go to a field.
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

/** What scrolls at the bottom of a drawing that fills the pane: a form, a text, the editor in it. A part that has nothing to scroll gives way to one inside it that has. */
const scrollersIn = (part: HTMLElement, bottom: number): HTMLElement[] => {
  const own = scrolls(part);
  if (own && part.scrollHeight > part.clientHeight + 1) return [part];
  const inner = [...part.children].flatMap((child) =>
    child instanceof HTMLElement && child.getClientRects().length > 0 && child.getBoundingClientRect().bottom >= bottom - 1
      ? scrollersIn(child, bottom)
      : [],
  );
  return inner.length > 0 || !own ? inner : [part];
};

const drawingIn = (column: HTMLElement) => column.querySelector<HTMLElement>(":scope > .k2-canvas[data-fill]");
/**
 * What scrolls to the bottom of the pane, whose end keeps the bar's room: a table that scrolls itself, the columns of a
 * split that is all the pane holds, what scrolls in a drawing that fills the pane, or the pane's own column.
 */
const endsOf = (column: HTMLElement): HTMLElement[] => {
  const drawing = drawingIn(column);
  const drawn = drawing ? scrollersIn(drawing, drawing.getBoundingClientRect().bottom) : [];
  if (drawn.length > 0) return drawn;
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
/** Gives a part of an app's drawing the room that the stylesheet gives the pane's own columns. */
const mark = (end: HTMLElement) => {
  if (end.hasAttribute("data-k2-unsaved-end")) return;
  if (!end.hasAttribute("data-k2-unsaved-rest")) end.style.setProperty("--k2-unsaved-own", getComputedStyle(end).paddingBottom);
  end.setAttribute("data-k2-unsaved-end", "");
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
  const at = Math.min(top, scroller.scrollTop);
  // (a page that is shorter than its window scrolls only by a part of the room)
  const content = scroller.scrollHeight - roomOf(end);
  // a pixel more, for the fractions `scrollHeight` leaves out; a page pulled past its end asks for no more than it has
  const seen = at > 0 ? Math.min(rest, Math.ceil(at + scroller.clientHeight - content) + 1) : 0;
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

/** The keys that move the caret. On a Mac the others only scroll the page, which then is a scroll of the person. */
const keys = keyboardPlatform() === "apple" ? /^Arrow/ : /^(Arrow|Home|End|Page)/;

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
  /** How high what stands below a drawing that fills the pane is, such as the list of changes of a `SettingsBar`. */
  let more = 0;
  const below = new WeakSet<Element>();
  /** Finds the ends again; the room of what is no longer one goes. */
  const find = () => {
    const before = ends;
    ends = endsOf(column);
    for (const end of before)
      if (!ends.includes(end)) {
        end.removeAttribute("data-k2-unsaved-end");
        letGo(end);
      }
    const inside = ends.some((end) => end.closest(".k2-canvas"));
    if (inside) ends.forEach(mark);
    column.toggleAttribute("data-k2-unsaved-inside", inside);
    column.toggleAttribute(
      "data-k2-unsaved-table",
      ends.some((end) => end.parentElement === column && end.classList.contains("k2-table-scroll")),
    );
    // it slides over the drawing at the end, above the bar, so the drawing leaves room for it too and stays where it is
    more = 0;
    for (let part = inside ? drawingIn(column)?.nextElementSibling : undefined; part; part = part.nextElementSibling) {
      const { position, marginTop, marginBottom } = getComputedStyle(part);
      if (part === bar || /absolute|fixed/.test(position) || part.getClientRects().length === 0) continue;
      more += part.getBoundingClientRect().height + Number.parseFloat(marginTop) + Number.parseFloat(marginBottom);
      if (below.has(part)) continue;
      below.add(part);
      if (!part.matches(".k2-canvas")) part.setAttribute("data-k2-unsaved-below", "");
      sizes.observe(part);
    }
    column.toggleAttribute("data-k2-unsaved-more", more > 0);
    column.style.setProperty("--k2-unsaved-more", `${more}px`);
  };

  const hold = () => {
    find();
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

  /** Somebody has scrolled their field under the bar since they last wrote or went to a field. */
  let away = false;
  /** They did one of both with the pointer still down. */
  let due = false;
  /** Where the page was moved to from here, to tell it from a scroll of the person. */
  const placed = new WeakMap<Element, number>();
  /** The field in use, or what else the keyboard has reached. */
  const inUse = (): HTMLElement | undefined => {
    const active = document.activeElement;
    const field = active?.closest("[popover]") ? focused : active;
    if (!(field instanceof HTMLElement) || !field.isConnected || bar.contains(field) || !pane.contains(field)) return undefined;
    return field.closest(fields) || field.matches(":focus-visible") ? field : undefined;
  };
  const reveal = () => {
    const field = pressed || away ? undefined : inUse();
    if (!field) return;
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
      placed.set(node, node.scrollTop);
    }
  };

  let frame = 0;
  let left = 0;
  /** Where the page stood when the bar came or changed its height, until the stylesheet knows that height. */
  let stood: Map<HTMLElement, number> | undefined;
  const next = () => {
    due &&= pressed;
    reveal();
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
    find();
    stood = new Map(ends.map((end) => [end, scrollerOf(end).scrollTop]));
    for (const end of ends) keep(end, Math.max(roomOf(end), needed() + more));
    paint();
    reveal();
    soon();
  };
  /** Somebody writes or goes to a field: it comes up, after a press once the pointer is up. */
  const ask = () => {
    away = false;
    if (pressed) due = true;
    else soon();
  };
  const selected = () => {
    if (writes(focused)) ask();
  };
  // in the frame of the key, before the browser tells of the selection
  const moved = (event: KeyboardEvent) => {
    if (keys.test(event.key) && writes(focused)) ask();
  };
  const down = ({ target }: PointerEvent) => {
    // a field that has the focus already and is pressed again; in a text the caret tells (it may be its scrollbar)
    const field = focused?.closest(fields) ?? focused;
    if (target instanceof Node && !writes(focused) && field?.contains(target)) ask();
  };
  const up = ({ type }: Event) => {
    if (type === "pointercancel") due = false;
    if (!due) return;
    // on `mouseup`, before the click, so a list or a calendar opens at the field's last place
    if (type === "mouseup") reveal();
    soon();
  };
  const scrolled = ({ target }: Event) => {
    const node = target === document ? document.scrollingElement : target;
    if (!(node instanceof Element)) return;
    // the drawing has another part now
    if (ends.some((end) => !end.isConnected)) fit();
    // What stands below the drawing goes again on the way back up, unless somebody is in it (a question).
    const active = document.activeElement;
    const drawing = more > 0 ? drawingIn(column) : null;
    if (drawing?.contains(node) && node.scrollTop + node.clientHeight < node.scrollHeight - 1)
      if (drawing.contains(active) || !column.contains(active)) column.scrollTop = 0;
    // what the browser scrolls for a field that is just asked for is no scroll of the person
    if (left > 0 || due || placed.get(node) === node.scrollTop) return;
    const field = inUse();
    if (field && node.contains(field))
      away = (field.closest(".k2-field") ?? field).getBoundingClientRect().bottom > bar.getBoundingClientRect().top;
  };

  const sizes = new ResizeObserver((entries) => {
    // (at another width a table turns into rows that scroll with the page, and back)
    const other = () => {
      const now = endsOf(column);
      return now.length !== ends.length || now.some((end) => !ends.includes(end));
    };
    if (entries.some(({ target }) => target === bar || below.has(target) || (target === column && other()))) fit();
    else reveal();
  });
  fit();
  const parts = new MutationObserver(fit);
  parts.observe(column, { childList: true });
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
    ask();
  };
  follow();
  pane.addEventListener("focusin", follow);
  pane.addEventListener("input", ask);
  pane.addEventListener("keydown", moved);
  pane.addEventListener("invalid", ask, true);
  document.addEventListener("selectionchange", selected);
  document.addEventListener("pointerdown", down, true);
  for (const type of ["pointerup", "pointercancel", "mouseup"]) document.addEventListener(type, up, true);
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });

  onCleanup(() => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    themes.disconnect();
    parts.disconnect();
    pane.removeEventListener("focusin", follow);
    pane.removeEventListener("input", ask);
    pane.removeEventListener("keydown", moved);
    pane.removeEventListener("invalid", ask, true);
    document.removeEventListener("selectionchange", selected);
    document.removeEventListener("pointerdown", down, true);
    for (const type of ["pointerup", "pointercancel", "mouseup"]) document.removeEventListener(type, up, true);
    document.removeEventListener("scroll", scrolled, true);
    column.removeAttribute("data-k2-unsaved-inside");
    column.removeAttribute("data-k2-unsaved-table");
    column.removeAttribute("data-k2-unsaved-more");
    column.style.removeProperty("--k2-unsaved-more");
    for (const part of column.querySelectorAll(":scope > [data-k2-unsaved-below]")) part.removeAttribute("data-k2-unsaved-below");
    for (const end of ends) {
      end.removeAttribute("data-k2-unsaved-end");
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
