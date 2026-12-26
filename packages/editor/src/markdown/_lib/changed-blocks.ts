import { syntaxTree } from "@codemirror/language";
import type { Transaction } from "@codemirror/state";
import { Tree, type TreeBuffer } from "@lezer/common";

export type MarkdownSpan = { from: number; to: number };
const changedBlocks = new WeakMap<Transaction, readonly MarkdownSpan[]>();
const blocks = (tree: Tree, offset = 0, result = new Map<Tree | TreeBuffer, number>()): Map<Tree | TreeBuffer, number> => {
  tree.children.forEach((child, i) => {
    const from = offset + tree.positions[i]!;
    if (child instanceof Tree && child.type.isAnonymous) blocks(child, from, result);
    else result.set(child, from);
  });
  return result;
};

/** Markdown reparses whole top-level blocks and reuses the other child trees.
 * Compare those identities, including parser-only progress, before visiting nodes.
 */
export const changedMarkdownBlocks = (tr: Transaction): readonly MarkdownSpan[] => {
  const cached = changedBlocks.get(tr);
  if (cached) return cached;
  const before = syntaxTree(tr.startState);
  const after = syntaxTree(tr.state);
  if (before === after) return [];
  const old = blocks(before);
  const spans: MarkdownSpan[] = [];
  for (const [child, from] of blocks(after)) {
    const previous = old.get(child);
    if (previous !== undefined && tr.changes.mapPos(previous, 1) === from) old.delete(child);
    else spans.push({ from, to: from + child.length });
  }
  for (const [child, from] of old) spans.push({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(from + child.length, 1) });
  const merged = mergeMarkdownSpans(spans);
  changedBlocks.set(tr, merged);
  return merged;
};

/** What the tree marks as something else than words. A `$`, a `#` or another mark of a notebook inside it is only a sign. */
const NOT_PROSE = new Set(["FencedCode", "CodeBlock", "InlineCode", "HeaderMark", "URL"]);
type NamedSpan = MarkdownSpan & { name: string };
const notProse = (tree: Tree, from: number, to: number): NamedSpan[] => {
  const found: NamedSpan[] = [];
  tree.iterate({
    from,
    to,
    enter: ({ name, from, to }) => {
      if (!NOT_PROSE.has(name)) return;
      found.push({ name, from, to });
      return false;
    },
  });
  return found;
};

/**
 * Whether an edit makes words code or code words again, anywhere in the note: an open fence takes everything below it, a
 * backtick the rest of its paragraph. The edited line does not tell. While the parser is not done with the note, its
 * last part is left out; the finished tree arrives in a transaction of its own.
 */
export const changesProse = (tr: Transaction): boolean => {
  const before = syntaxTree(tr.startState);
  const after = syntaxTree(tr.state);
  const back = tr.changes.invertedDesc;
  const end = after.length < tr.state.doc.length ? after.length : Number.POSITIVE_INFINITY;
  const moved = (was: number, now: number) => now < tr.changes.mapPos(was, -1) || now > tr.changes.mapPos(was, 1);
  return changedMarkdownBlocks(tr).some(({ from, to }) => {
    const old = notProse(before, back.mapPos(from, -1), back.mapPos(to, 1)).filter((span) => tr.changes.mapPos(span.to, -1) < end);
    const now = notProse(after, from, to).filter((span) => span.to < end);
    return (
      old.length !== now.length ||
      now.some((span, index) => {
        const was = old[index]!;
        return span.name !== was.name || moved(was.from, span.from) || moved(was.to, span.to);
      })
    );
  });
};

export const mergeMarkdownSpans = (spans: MarkdownSpan[]): MarkdownSpan[] => {
  const merged: MarkdownSpan[] = [];
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    const previous = merged.at(-1);
    if (previous && span.from <= previous.to) previous.to = Math.max(previous.to, span.to);
    else merged.push({ ...span });
  }
  return merged;
};

/** Sorted, merged spans allow bounded lookups even for a bulk transaction. */
export const intersectsMarkdownSpans = (spans: readonly MarkdownSpan[], from: number, to: number): boolean => {
  let low = 0,
    high = spans.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (spans[middle]!.to <= from) low = middle + 1;
    else high = middle;
  }
  return low < spans.length && spans[low]!.from < to;
};

export const markdownBlockAt = (tree: Tree, position: number): MarkdownSpan => {
  let node = tree.resolve(position, 1);
  if (!node.parent) node = tree.resolve(position, -1);
  if (!node.parent) return { from: position, to: position };
  while (node.parent?.parent) node = node.parent;
  return { from: node.from, to: node.to };
};
