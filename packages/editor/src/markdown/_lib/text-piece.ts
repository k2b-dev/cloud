/** Cuts out of a long text the small piece around one place that shows there what the whole text shows. */
import { gfmTables } from "@k2b/ui/text-editor/model";
import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/markdown";
import { noticesIn } from "../info-blocks";
import { blockMathPattern } from "./math-syntax";

type Span = { from: number; to: number };

export type TextPiece = {
  text: string;
  /** Where the piece ends in the whole text. */
  to: number;
  /** The place in the whole text of a place in the piece. */
  placeOf: (at: number) => number;
};

/** The blocks of a text alone: it reads no line for its links and marks, which takes most of the time. */
const blockReader = parser.configure([
  gfmTables,
  { remove: ["Escape", "Entity", "InlineCode", "HTMLTag", "Emphasis", "HardBreak", "Link", "Image", "LinkEnd"] },
]);
const CONTAINERS = new Set(["Blockquote", "BulletList", "OrderedList", "ListItem"]);
/** Whole lines of code, HTML or an address. Nothing in them is a link. */
const LITERAL = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "LinkReference"]);

/** The blocks up to the end of the one at `end`; what stands behind it changes none of them. */
const blocksUpTo = (text: string, end: number) => {
  const parse = blockReader.startParse(text);
  parse.stopAt(end);
  let tree = parse.advance();
  while (!tree) tree = parse.advance();
  return tree;
};

/**
 * Finds the piece around a place of `text`: a paragraph, also one of a list or a quote, a table row with its header, or
 * the outermost item or quote from its beginning up to there. A formula, a notice and one of the `covers` (blocks that show
 * something else in place of their text) are never cut. `null` where the text is no Markdown.
 */
export const textPieces = (text: string, covers: readonly Span[] = []): ((at: number) => TextPiece | null) => {
  const notices: Span[] = noticesIn(text);
  const whole: Span[] = [...covers, ...notices];
  for (const { index, 0: found } of text.matchAll(blockMathPattern())) whole.push({ from: index, to: index + found.length });

  let known: { tree: ReturnType<typeof blocksUpTo>; end: number } | undefined;
  const lineStart = (at: number) => text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = (at: number) => {
    const end = text.indexOf("\n", at);
    return end < 0 ? text.length : end;
  };
  /**
   * Where a paragraph of a list or a quote can begin without what stands above it: at the mark of its own item, or at its
   * own line of the quote. The lines after its first one go on with it at any depth. `null` where it needs more.
   */
  const ownStart = (path: readonly SyntaxNode[]) => {
    const block = path.at(-1);
    const item = path.at(-2);
    if (block?.name !== "Paragraph" || !item) return null;
    const around = path.slice(0, -1).map(({ name }) => name);
    const quotes = around.findIndex((name) => name !== "Blockquote");
    if (quotes < 0) return lineStart(block.from);
    if (item.name !== "ListItem" || lineStart(item.from) !== lineStart(block.from)) return null;
    if (quotes > 0) return around.length === quotes + 2 ? lineStart(block.from) : null;
    return around.includes("Blockquote") ? null : item.from;
  };
  /** The block of a place, and where the outermost one around it begins; of a list, its item is enough. */
  const blockAt = (at: number) => {
    if (!known || at > known.end) {
      // The first place is often the only one that is asked for.
      const end = known ? text.length : lineEnd(at);
      known = { tree: blocksUpTo(text, end), end };
    }
    const path = [];
    for (let node = known.tree.resolveInner(at, 1); node.parent; node = node.parent) path.unshift(node);
    const block = path.find(({ name }) => !CONTAINERS.has(name)) ?? path.at(-1);
    const outer = path[0]?.name.endsWith("List") ? path[1] : path[0];
    const lines = { from: lineStart(outer?.from ?? at), to: lineEnd(block?.to ?? at) };
    return { block, ...lines, near: ownStart(path) ?? lines.from, alone: block === path[0] };
  };

  return (at) => {
    const { block, alone, near, ...lines } = blockAt(at);
    // A notice is drawn from its own lines, also where a mistake above it makes code of them.
    const notice = notices.find(({ from, to }) => from <= at && at < to);
    if (!notice && block && LITERAL.has(block.name)) return null;
    let { from, to } = notice ?? { from: near, to: lines.to };
    const cut = () => whole.find((span) => span.from < to && from < span.to && (span.from < from || to < span.to));
    if (!notice && cut()) from = lines.from;
    for (let span = cut(); span; span = cut()) {
      from = Math.min(from, blockAt(span.from).from);
      to = Math.max(to, span.to, blockAt(span.to - 1).to);
    }
    if (!notice && alone && block?.name === "Table" && !whole.some((span) => span.from < to && from < span.to)) {
      const row = block.getChildren("TableRow").find((row) => row.from <= at && at <= row.to);
      const head = lineEnd(block.getChild("TableDelimiter")?.to ?? to) + 1;
      if (!row) return { text: text.slice(from, head - 1), to: head - 1, placeOf: (place) => from + place };
      const start = lineStart(row.from);
      const end = lineEnd(row.to);
      const size = head - from;
      return {
        text: text.slice(from, head) + text.slice(start, end),
        to: end,
        placeOf: (place) => (place < size ? from + place : start + place - size),
      };
    }
    return { text: text.slice(from, to), to, placeOf: (place) => from + place };
  };
};
