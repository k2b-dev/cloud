import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { Tree } from "@lezer/common";
import { sizedImageSyntax } from "../image-syntax";
import { bracketLinkSyntax, scriptLinkSyntax } from "../link-syntax";
import { extractDataBlocks } from "./named-blocks";
import { propertyBlockEnd } from "./property-block";
import { extractNotebookDirectiveRanges } from "./query-blocks";
import { findTags, hashWords, type Tag } from "./tags";

/** The Markdown of a note as the editor reads it, so the index finds the tags that the editor draws. */
const { parser } = markdown({
  base: markdownLanguage,
  extensions: [sizedImageSyntax, bracketLinkSyntax, scriptLinkSyntax],
}).language;

const NO_TAGS_IN = new Set([
  "FencedCode",
  "CodeBlock",
  "InlineCode",
  "Image",
  "URL",
  "Autolink",
  "LinkReference",
  "HTMLBlock",
  "HTMLTag",
  "Comment",
  "CommentBlock",
]);

/**
 * Whether a "#" at `at` stands in code, a link, a picture, HTML or a formula, which show their text as it is. A link
 * without an address is plain text.
 */
export const tagsHiddenAt = (slice: (from: number, to: number) => string, tree: Tree, at: number): boolean => {
  for (let node = tree.resolveInner(at, 1); ; ) {
    if (NO_TAGS_IN.has(node.name)) return true;
    if (node.name === "Link" && (node.getChild("URL") || node.getChild("LinkLabel"))) return true;
    if (node.name === "TableCell" && slice(node.from, node.from + 1) === "=") return true;
    if (!node.parent) return false;
    node = node.parent;
  }
};

/**
 * Blocks such as `:::query` and `:::data` draw their own view of their lines. A notice shows text, and its tags. What
 * stands in the note's properties is no text either: whether a "#" is a tag there depends on the kind of the property.
 */
const drawnBlocks = (text: string): { from: number; to: number }[] =>
  text.includes(":::")
    ? [
        { from: 0, to: propertyBlockEnd(text) },
        ...extractNotebookDirectiveRanges(text),
        ...extractDataBlocks(text).map(({ blockStart, blockEnd }) => ({ from: blockStart, to: blockEnd })),
      ]
    : [];

const inText = <Word extends Tag>(text: string, words: Word[], tree: () => Tree): Word[] => {
  if (!words.length) return words;
  const blocks = drawnBlocks(text);
  const parsed = tree();
  return words.filter(
    ({ from, to }) =>
      !blocks.some((block) => block.from <= from && to <= block.to) && !tagsHiddenAt((start, end) => text.slice(start, end), parsed, from),
  );
};

/** The tags of a note in their order. An editor passes the tree it already has. */
export const tagsIn = (text: string, tree?: Tree): Tag[] => inText(text, findTags(text), () => tree ?? parser.parse(text));

/** Every "#" with a name that a drawn part of a note shows as text; `starts` says which of them are tags. */
export const shownHashWords = (text: string): (Tag & { starts: boolean })[] => inText(text, hashWords(text), () => parser.parse(text));

/** The name of each tag of a note, once. */
export const noteTags = (note: string | null | undefined): string[] => [...new Set(note ? tagsIn(note).map(({ name }) => name) : [])];
