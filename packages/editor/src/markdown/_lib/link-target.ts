/** Where a link or a picture of the Markdown tree leads. The text, a table cell and a notice draw their links from here. */
import type { SyntaxNode, Tree } from "@lezer/common";
import { parseNoteLink } from "../lib/heading-anchors";
import { parseSizedMarkdownImage } from "../lib/markdown-image";
import { extractAttachmentId } from "../urls";

type Read = (from: number, to: number) => string;
export type LinkTarget = { label: string; url: string; title: string | null };

const wordOf = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const addressOf = (text: string) => (/^<.*>$/.test(text) ? text.slice(1, -1) : text);

/** The addresses a text gives to a word, `[word]: address`. The first one of a word counts. */
const definitions = new WeakMap<Tree, Map<string, { url: string; title: string | null }>>();
const definitionsIn = (tree: Tree, read: Read) => {
  let known = definitions.get(tree);
  if (known) return known;
  known = new Map();
  tree.iterate({
    enter: ({ name, node }) => {
      if (name !== "LinkReference") return;
      const [label, url, title] = ["LinkLabel", "URL", "LinkTitle"].map((part) => node.getChild(part));
      const word = label && wordOf(read(label.from + 1, label.to - 1));
      if (word && url && !known!.has(word))
        known!.set(word, { url: addressOf(read(url.from, url.to)), title: title ? read(title.from + 1, title.to - 1) : null });
      return false;
    },
  });
  definitions.set(tree, known);
  return known;
};

/** The name of a link as its pill shows it: a picture counts with its own text. */
const labelOf = (node: SyntaxNode, from: number, to: number, read: Read): string => {
  let label = "";
  let at = from;
  for (const image of node.getChildren("Image")) {
    label += read(at, image.from) + (targetOf(image, read)?.label ?? "");
    at = image.to;
  }
  return (label + read(at, to)).replace(/\\([\\[\]])/g, "$1");
};

/** `null` where the text only looks like a link, such as "[later]" without an address. */
export const targetOf = (node: SyntaxNode, read: Read, tree?: Tree): LinkTarget | null => {
  if (node.name === "Autolink") {
    const url = node.getChild("URL");
    return url && { label: read(url.from, url.to), url: read(url.from, url.to), title: null };
  }
  const sized = node.name === "Image" ? parseSizedMarkdownImage(read(node.from, node.to)) : null;
  if (sized) return { label: sized.alt, url: sized.href, title: sized.title };
  const [open, close, address] = node.getChildren("LinkMark");
  if (!open || !close) return null;
  const label = labelOf(node, open.to, close.from, read);
  // An address in the name of a link is none of the link itself.
  const url = node.getChildren("URL").find(({ from }) => from >= close.to);
  const title = node.getChildren("LinkTitle").find(({ from }) => from >= close.to);
  if (url) return { label, url: addressOf(read(url.from, url.to)), title: title ? read(title.from + 1, title.to - 1) : null };
  if (address || !tree) return null;
  const word = node.getChildren("LinkLabel").find(({ from }) => from >= close.to);
  const named = (word && wordOf(read(word.from + 1, word.to - 1))) || wordOf(read(open.to, close.from));
  const definition = named ? definitionsIn(tree, read).get(named) : undefined;
  return definition ? { label, ...definition } : null;
};

/** A note of the host or one of its files, which only the host's own address scheme can name. */
export const namesOwnContent = (url: string): boolean => parseNoteLink(url) !== null || extractAttachmentId(url) !== null;
