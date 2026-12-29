/** Links, files and code in a text that is drawn as one piece, such as a table cell or a notice. */
import { markdownLinkReference, renderMarkdownLink } from "@k2b/ui";
import { GFM, parser } from "@lezer/markdown";
import { sizedImageSyntax } from "../image-syntax";
import { parseNoteLink } from "../lib/heading-anchors";
import { bracketLinkSyntax } from "../link-syntax";
import { extractAttachmentId, isSafeMarkdownUrl } from "../urls";
import { escapeHtml } from "./escape-html";
import { definitionsIn, type NamedAddress, namesOwnContent, picturesIn, targetOf } from "./link-target";
import { blockMathPattern } from "./math-syntax";

/** The same Markdown as the text around it. */
const reader = parser.configure([GFM, sizedImageSyntax, bracketLinkSyntax]);

/** The blocks of a text alone: it reads no line for its links and marks, which takes most of the time. */
const blockReader = parser.configure({
  remove: ["Escape", "Entity", "InlineCode", "HTMLTag", "Emphasis", "HardBreak", "Link", "Image", "LinkEnd"],
});
const LITERAL = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "LinkReference"]);

/** Where whole lines of a note are code, HTML, a formula or an address, so nothing in them is a link; read up to `end`. */
export const literalBlocks = (text: string, end = text.length): { from: number; to: number }[] => {
  const blocks = [...text.matchAll(blockMathPattern())]
    .map(({ index, 0: { length } }) => ({ from: index, to: index + length }))
    .filter(({ from, to }) => (from === 0 || text[from - 1] === "\n") && (to === text.length || text[to] === "\n"));
  // Without one of these signs a text has no other such block.
  const read = text.slice(0, end);
  if (!/```|~~~|<|\]:|\t| {4}/.test(read)) return blocks;
  blockReader.parse(read).iterate({
    enter: ({ name, from, to }) => {
      if (!LITERAL.has(name)) return;
      blocks.push({ from, to });
      return false;
    },
  });
  return blocks;
};

export type InlinePiece =
  | { kind: "code"; from: number; to: number; text: string }
  | { kind: "link"; from: number; to: number; label: string; url: string; title: string | null; pictures: string[] };

/**
 * The links and the code of `text`, in their order. A cell and a line are part of a paragraph, whatever they begin with;
 * `blocks` reads a text of its own, with lists and code blocks. A picture counts as a link to its file. `named` finds the
 * address of a word that stands elsewhere in the note. A formula is source here, so a link between two "$" is a link.
 */
export const inlinePieces = (text: string, { blocks = false, named }: { blocks?: boolean; named?: NamedAddress } = {}): InlinePiece[] => {
  if (!/[`\]<]/.test(text)) return [];
  const pieces: InlinePiece[] = [];
  const shift = blocks ? 0 : 1;
  const source = blocks ? text : `a${text}`;
  const read = (from: number, to: number) => source.slice(from, to);
  const tree = reader.parse(source);
  const address: NamedAddress = (word) => definitionsIn(tree, read).get(word) ?? named?.(word);
  tree.iterate({
    enter: ({ name, node }) => {
      const [from, to] = [node.from - shift, node.to - shift];
      if (name === "InlineCode" || name === "FencedCode" || name === "CodeBlock") {
        const marks = node.getChildren("CodeMark");
        const inner = name === "InlineCode" && marks.length > 1 ? read(marks[0]!.to, marks.at(-1)!.from) : read(node.from, node.to);
        // One space at both ends only keeps a backtick of the code away from its marks.
        pieces.push({ kind: "code", from, to, text: /^ .*[^ ].* $/s.test(inner) && name === "InlineCode" ? inner.slice(1, -1) : inner });
        return false;
      }
      if (name !== "Link" && name !== "Image" && name !== "Autolink") return;
      const target = targetOf(node, read, address);
      // A note is no picture.
      if (!target || (name === "Image" && parseNoteLink(target.url))) return;
      const pictures = picturesIn(node).flatMap((image) => targetOf(image, read, address)?.url ?? []);
      pieces.push({ kind: "link", from, to, ...target, pictures });
      return false;
    },
  });
  return pieces;
};

export type ReferenceUrls = {
  /** The address in the host of one of its notes or files; `null` where it has none. */
  resolve: (kind: "note" | "file", url: string) => string | null;
  named?: NamedAddress;
  locale?: string;
};

type LinkPiece = Extract<InlinePiece, { kind: "link" }>;
const picturesOf = ({ label, pictures }: LinkPiece) =>
  pictures.filter((url) => extractAttachmentId(url)).map((url) => ({ label: label.trim() || url, url, title: null }));

/**
 * The link as rendered Markdown shows it, a picture as a link to its file, also one in the name of a link; `null` where the
 * text stays as it is written.
 */
export const pieceHtml = (piece: LinkPiece, urls: ReferenceUrls): string | null => {
  const link = linkHtml(piece, urls);
  return link && [link, ...picturesOf(piece).flatMap((picture) => linkHtml(picture, urls) ?? [])].join(" ");
};

const linkHtml = ({ label, url, title }: Pick<LinkPiece, "label" | "url" | "title">, { resolve, locale }: ReferenceUrls): string | null => {
  const note = parseNoteLink(url);
  const attachment = extractAttachmentId(url);
  const href = note ? resolve("note", url) : attachment ? resolve("file", url) : url;
  // A host without a notebook leaves a note's own address as it is.
  if (href === null || (!(note && href === url) && !isSafeMarkdownUrl(href))) return null;
  if (!namesOwnContent(url) && !label.trim()) return null;
  const reference = attachment ? { kind: "file" as const } : note ? { kind: note.anchor ? ("heading" as const) : ("note" as const) } : null;
  const known = reference ?? markdownLinkReference(href);
  const html = renderMarkdownLink({
    href,
    html: escapeHtml(label),
    text: label,
    title: title ?? undefined,
    target: known ? undefined : "_blank",
    reference: known,
    locale,
  });
  return attachment ? html.replace("<a ", () => `<a data-attachment="${attachment}" `) : html;
};

/** The addresses of the links that `pieceHtml` draws in `text`, each with its place. */
export const drawnReferences = (text: string, urls: ReferenceUrls, blocks = false): { url: string; from: number }[] =>
  inlinePieces(text, { blocks, named: urls.named }).flatMap((piece) =>
    piece.kind === "link" && pieceHtml(piece, urls) !== null
      ? [piece, ...picturesOf(piece)].map(({ url }) => ({ url, from: piece.from }))
      : [],
  );

/** A press on a link inside a drawn block leads there, and does not reach the block, which would show its source. */
export const connectReferences = (element: HTMLElement, open?: (url: string, ref: string, label: string) => void): void => {
  for (const link of element.querySelectorAll<HTMLAnchorElement>("a")) {
    link.onmousedown = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    link.onkeydown = (event) => event.stopPropagation();
    link.onclick = (event) => {
      event.stopPropagation();
      const { attachment } = link.dataset;
      if (!attachment || !open) return;
      event.preventDefault();
      open(link.getAttribute("href")!, `attach://${attachment}`, link.textContent ?? "");
    };
  }
};
