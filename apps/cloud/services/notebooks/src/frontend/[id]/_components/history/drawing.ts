/**
 * Draws one version of a note over another: the two are compared by their parts, and only parts that differ are
 * touched. A part is a block of the page, an entry of a list, a row of a table and, in a row with other words, a cell.
 * Everything else stays the same element, with its picture, its diagram and its place.
 *
 * A part of text that takes the place of another one keeps its element too, and only the words that differ change:
 * where an element comes or goes, the browser styles everything beside it again, which is the whole note.
 */

/** A version as its HTML says it. Its nodes are never shown, so they compare with the next version's for good. */
export type Drawing = DocumentFragment;

/** What holds further parts. Everything else is one part. */
const HOLDS_PARTS = new Set(["UL", "OL", "TABLE", "THEAD", "TBODY", "TR"]);
const holdsParts = (node: Node): node is Element =>
  node instanceof Element && (HOLDS_PARTS.has(node.tagName) || node.matches(".md-table-wrap, .notebook-book-query"));

/** Takes out the empty space between parts, which shows nothing and would count as one. */
const tidy = (parent: ParentNode & Node) => {
  for (const node of [...parent.childNodes]) {
    if (node instanceof Text && !node.data.trim()) node.remove();
    else if (holdsParts(node)) tidy(node);
  }
};

export const readDrawing = (html: string): Drawing => {
  const template = document.createElement("template");
  template.innerHTML = html;
  tidy(template.content);
  return template.content;
};

const words = new WeakMap<Node, string>();
/** A part's whole markup, by which two versions know it as the same. */
const keyOf = (node: Node): string => {
  let key = words.get(node);
  if (key === undefined) {
    key = node instanceof Element ? node.outerHTML : (node.textContent ?? "");
    words.set(node, key);
  }
  return key;
};
const shells = new WeakMap<Element, string>();
/** The element without what stands in it. */
const shellOf = (element: Element): string => {
  let shell = shells.get(element);
  if (shell === undefined) {
    shell = (element.cloneNode(false) as Element).outerHTML;
    shells.set(element, shell);
  }
  return shell;
};

/** Reads every key of a drawing, so that showing it later only compares them. */
export const prepareDrawing = (drawing: Drawing): void => {
  const read = (parent: Node) => {
    for (const node of parent.childNodes) {
      keyOf(node);
      if (holdsParts(node)) {
        shellOf(node);
        read(node);
      }
    }
  };
  read(drawing);
};

/** The longest run of rising numbers; the numbers themselves, in order. */
const rising = (numbers: readonly number[]): Set<number> => {
  const tails: number[] = [];
  const before = new Map<number, number | undefined>();
  for (const number of numbers) {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle]! < number) low = middle + 1;
      else high = middle;
    }
    before.set(number, tails[low - 1]);
    tails[low] = number;
  }
  const kept = new Set<number>();
  for (let at = tails.at(-1); at !== undefined; at = before.get(at)) kept.add(at);
  return kept;
};

/**
 * For each part of `after`, the place of the same part in `before`, or -1. The matches keep their order, so what stays
 * never moves past something else that stays. Parts that are there once on both sides lead; equal neighbors follow them.
 */
export const matchParts = (before: readonly string[], after: readonly string[]): number[] => {
  const matched = new Array<number>(after.length).fill(-1);
  const count = (keys: readonly string[]) => {
    const places = new Map<string, number>();
    for (const [index, key] of keys.entries()) places.set(key, places.has(key) ? -1 : index);
    return places;
  };
  const [old, now] = [count(before), count(after)];
  const unique = after.flatMap((key, index) => {
    const at = old.get(key) ?? -1;
    return at >= 0 && now.get(key) === index ? [{ index, at }] : [];
  });
  const kept = rising(unique.map(({ at }) => at));
  for (const { index, at } of unique) if (kept.has(at)) matched[index] = at;
  // From each match, and from both ends, equal neighbors belong together.
  let free = 0;
  for (let index = 0; index < after.length; index++) {
    if (matched[index]! >= 0) free = matched[index]! + 1;
    else if (free < before.length && before[free] === after[index]) matched[index] = free++;
  }
  let until = before.length - 1;
  let taken = new Set(matched);
  for (let index = after.length - 1; index >= 0; index--) {
    if (matched[index]! >= 0) until = matched[index]! - 1;
    else if (until >= 0 && !taken.has(until) && before[until] === after[index]) {
      matched[index] = until--;
      taken = taken.add(matched[index]!);
    }
  }
  return matched;
};

export type Changes = {
  /** New parts and parts with other words, in the order of the page. */
  added: Element[];
  /** What stands where a part went away without another one in its place: the part before it, else the one after. */
  closed: Element[];
};

/** Parts that are taken out and may come back with the next version, such as a picture or a drawn diagram. */
export type Kept = Map<string, Element>;
const WORTH_KEEPING = "img, figure";
const KEPT_MAX = 40;

/** Text that takes the words of another version in its own element. What holds a picture or a figure is replaced. */
const TEXT = "p, h1, h2, h3, h4, h5, h6, li, th, td, blockquote, .nb-head";
const holdsText = (node: Node): node is Element => node instanceof Element && node.matches(TEXT) && !node.querySelector(WORTH_KEEPING);

/** Changes `live`, which shows `from`, until it reads like `to`, by as little as possible. */
const rewrite = (live: Element, from: Element, to: Element): void => {
  for (const { name } of from.attributes) if (!to.hasAttribute(name)) live.removeAttribute(name);
  for (const { name, value } of to.attributes) if (live.getAttribute(name) !== value) live.setAttribute(name, value);
  const shown = [...live.childNodes];
  const before = from.childNodes;
  const after = [...to.childNodes];
  const alike = (node: Node, index: number) => node.nodeName === before[index]!.nodeName && node.nodeName === shown[index]!.nodeName;
  if (shown.length !== before.length || shown.length !== after.length || !after.every(alike)) {
    live.replaceChildren(...after.map((node) => node.cloneNode(true)));
    return;
  }
  for (const [index, node] of after.entries()) {
    const was = before[index]!;
    const now = shown[index]!;
    if (keyOf(was) === keyOf(node)) continue;
    if (now instanceof HTMLElement && was instanceof HTMLElement && node instanceof HTMLElement) rewrite(now, was, node);
    else now.replaceWith(node.cloneNode(true));
  }
};

/** How many of the same parts two elements have at the same place, to know a row again whose neighbors changed too. */
const shared = (a: Element, b: Element) =>
  [...a.childNodes].reduce((sum, node, index) => sum + (b.childNodes[index] && keyOf(node) === keyOf(b.childNodes[index]!) ? 1 : 0), 0);

/** Changes `live`, which shows `from`, until it shows `to`. */
export const patchParts = (live: ParentNode & Node, from: ParentNode & Node, to: ParentNode & Node, kept: Kept): Changes => {
  const changes: Changes = { added: [], closed: [] };
  const draw = (node: Node): Node => {
    const key = keyOf(node);
    const known = node instanceof Element ? kept.get(key) : undefined;
    if (known) kept.delete(key);
    const drawn = known ?? node.cloneNode(true);
    if (drawn instanceof Element) changes.added.push(drawn);
    return drawn;
  };
  const patch = (parent: ParentNode & Node, old: Node, next: Node) => {
    const shown = [...parent.childNodes];
    const before = [...old.childNodes];
    const after = [...next.childNodes];
    if (shown.length !== before.length) {
      parent.replaceChildren(...after.map(draw));
      return;
    }
    const matched = matchParts(before.map(keyOf), after.map(keyOf));
    const used = new Set(matched);
    /** The old places between the matches around `index`, where a changed part may have stood. */
    const gapOf = (index: number): [number, number] => {
      let start = index;
      while (start > 0 && matched[start - 1]! < 0) start--;
      let end = index;
      while (end < matched.length && matched[end]! < 0) end++;
      return [start > 0 ? matched[start - 1]! + 1 : 0, end < matched.length ? matched[end]! : before.length];
    };
    let free = 0;
    const place = after.map((node, index): Node => {
      const at = matched[index]!;
      if (at >= 0) {
        free = at + 1;
        return shown[at]!;
      }
      if (holdsParts(node)) {
        const [start, end] = gapOf(index);
        const same = (one: Node): one is Element => holdsParts(one) && shellOf(one) === shellOf(node);
        const rows = before.slice(Math.max(start, free), end).filter(same);
        const was = node.tagName === "TR" && rows.length > 1 ? (rows.find((row) => shared(row, node) > 0) ?? rows[0]) : rows[0];
        if (was) {
          const found = before.indexOf(was);
          used.add(found);
          free = found + 1;
          const element = shown[found] as Element;
          patch(element, was, node);
          return element;
        }
      }
      if (holdsText(node)) {
        const [start, end] = gapOf(index);
        const from = Math.max(start, free);
        const found = before.slice(from, end).findIndex((one) => holdsText(one) && one.tagName === node.tagName);
        if (found >= 0) {
          const at = from + found;
          used.add(at);
          free = at + 1;
          const element = shown[at] as Element;
          rewrite(element, before[at] as Element, node);
          changes.added.push(element);
          return element;
        }
      }
      return draw(node);
    });
    const stays = new Set<Node>(shown.filter((_, index) => used.has(index)));
    for (const [index, node] of shown.entries()) {
      if (stays.has(node)) continue;
      if (node instanceof Element) {
        const above = shown.slice(0, index).findLast((one) => stays.has(one));
        const below = place[above ? place.indexOf(above) + 1 : 0];
        // Where another part took its place, that one is the change.
        if (!below || stays.has(below)) {
          const beside = above ?? below ?? parent;
          if (beside instanceof Element) changes.closed.push(beside);
        }
        if (node.matches(WORTH_KEEPING) || node.querySelector(WORTH_KEEPING)) {
          kept.set(keyOf(before[index]!), node);
          if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
        }
      }
      node.remove();
    }
    let cursor: ChildNode | null = parent.firstChild;
    for (const node of place) {
      if (node === cursor) cursor = cursor.nextSibling;
      else parent.insertBefore(node, cursor);
    }
  };
  patch(live, from, to);
  return changes;
};

/** The server's markup of a version as its first drawing; the browser compares from here on. */
export const adoptDrawing = (live: Element): void => tidy(live);
