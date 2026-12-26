import { elementFrom } from "@k2b/editor/markdown";

/** Attributes a panel writes onto the button that opened it; the new markup must not take them back. */
const KEPT = new Set(["id", "aria-expanded", "aria-controls", "data-open", "data-state"]);

const patchAttributes = (now: Element, next: Element) => {
  const keeps = (name: string) => now.hasAttribute("data-nb-part") && KEPT.has(name);
  for (const { name, value } of [...next.attributes]) if (!keeps(name) && now.getAttribute(name) !== value) now.setAttribute(name, value);
  if (now.hasAttribute("data-nb-part")) return;
  for (const { name } of [...now.attributes]) if (!next.hasAttribute(name)) now.removeAttribute(name);
};

/** A part of the line keeps its element when another part comes or goes before it, and a heading when one is inserted. */
const keyOf = (node: Node) =>
  node instanceof Element
    ? (node.getAttribute("data-nb-part") ?? node.querySelector(":scope > [data-nb-heading]")?.getAttribute("data-nb-heading") ?? null)
    : null;

const patchChildren = (now: Element, next: Element) => {
  const keyed = new Map([...now.childNodes].flatMap((node) => (keyOf(node) === null ? [] : [[keyOf(node), node] as const])));
  let at = now.firstChild;
  for (const wanted of [...next.childNodes]) {
    const key = keyOf(wanted);
    const kept = key === null ? at : keyed.get(key);
    if (kept && keyOf(kept) === key && kept.nodeName === wanted.nodeName) {
      if (kept === at) at = at.nextSibling;
      else now.insertBefore(kept, at);
      if (kept instanceof Element && wanted instanceof Element) {
        patchAttributes(kept, wanted);
        patchChildren(kept, wanted);
      } else if (kept.nodeValue !== wanted.nodeValue) kept.nodeValue = wanted.nodeValue;
    } else now.insertBefore(wanted, at);
  }
  while (at) {
    const rest: ChildNode | null = at.nextSibling;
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
