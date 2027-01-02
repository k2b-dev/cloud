import { elementFrom } from "@k2b/editor/markdown";
import { pageMoves } from "@k2b/editor/markdown/lib/page-moves";

/** Attributes a panel writes onto the button that opened it; the new markup must not take them back. */
const KEPT = new Set(["id", "aria-haspopup", "aria-expanded", "aria-controls", "data-open", "data-state"]);
const OPENS = ["data-nb-property", "data-nb-value", "data-nb-add-property"];

const patchAttributes = (now: Element, next: Element) => {
  const opens = now.hasAttribute("data-nb-part") || OPENS.some((name) => now.hasAttribute(name));
  const keeps = (name: string) => opens && KEPT.has(name);
  for (const { name, value } of [...next.attributes]) if (!keeps(name) && now.getAttribute(name) !== value) now.setAttribute(name, value);
  if (now.hasAttribute("data-nb-part")) return;
  for (const { name } of [...now.attributes]) if (!next.hasAttribute(name) && !keeps(name)) now.removeAttribute(name);
};

/**
 * A heading keeps its element when another one comes or goes before it, and when its own words change (`keepKeys`), and so
 * does a part of the line.
 */
const keyOf = (node: Node) => (node instanceof Element ? (node.getAttribute("data-nb-key") ?? node.getAttribute("data-nb-part")) : null);

/** A field that somebody writes in right now (`PropertyEditors`) is no part of the markup, and stays. */
const passOwn = (node: ChildNode | null): ChildNode | null => {
  while (node instanceof Element && node.hasAttribute("data-nb-own")) node = node.nextSibling;
  return node;
};

const patchChildren = (now: Element, next: Element) => {
  const keyed = new Map([...now.childNodes].flatMap((node) => (keyOf(node) === null ? [] : [[keyOf(node), node] as const])));
  // First of all, so that a heading below one that goes need not move: an element that moves loses the focus.
  const stays = new Set([...next.childNodes].map(keyOf));
  for (const [key, node] of keyed) if (!stays.has(key)) node.remove();
  let at = passOwn(now.firstChild);
  for (const wanted of [...next.childNodes]) {
    const key = keyOf(wanted);
    const kept = key === null ? at : keyed.get(key);
    if (kept && keyOf(kept) === key && kept.nodeName === wanted.nodeName) {
      if (kept === at) at = passOwn(at.nextSibling);
      else now.insertBefore(kept, at);
      if (kept instanceof Element && wanted instanceof Element) {
        patchAttributes(kept, wanted);
        patchChildren(kept, wanted);
      } else if (kept.nodeValue !== wanted.nodeValue) kept.nodeValue = wanted.nodeValue;
    } else now.insertBefore(wanted, at);
  }
  while (at) {
    const rest = passOwn(at.nextSibling);
    at.remove();
    at = rest;
  }
};

/**
 * Brings what stands under the title to `html` in place: a focused or open button stays the same element, so a save or
 * a typed task takes neither the focus nor an open panel away.
 */
export const patchHead = (head: Element, html: string): void => {
  const next = elementFrom(head.ownerDocument, html);
  patchAttributes(head, next);
  patchChildren(head, next);
};

/**
 * `patchHead` in a page that shows the note and scrolls. Once the head is out of view above, the text under it stays where
 * it is, before the next paint. A browser that anchors scrolling has moved the page already; this adds only the rest.
 */
export const patchHeadInPage = (head: Element, html: string, scroller: HTMLElement): void => {
  // The last row: the gap below the head changes with the contents, too.
  const text = (head.closest(".nb-title-meta-block") ?? head).parentElement!.lastElementChild!;
  const top = () => text.getBoundingClientRect().top;
  const before = top();
  const seen = head.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top;
  patchHead(head, html);
  if (seen || pageMoves(scroller).moving()) return;
  const moved = Math.round(top() - before);
  if (moved) scroller.scrollTop += moved;
  pageMoves(scroller).placed();
};
