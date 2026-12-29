/** Links, files and code in a text that is drawn as one piece, such as a table cell or a notice. */
import { markdownLinkReference, renderMarkdownLink } from "@k2b/ui";
import { GFM, parser } from "@lezer/markdown";
import { sizedImageSyntax } from "../image-syntax";
import { parseNoteLink } from "../lib/heading-anchors";
import { bracketLinkSyntax } from "../link-syntax";
import { extractAttachmentId, isSafeMarkdownUrl } from "../urls";
import { escapeHtml } from "./escape-html";
import { namesOwnContent, targetOf } from "./link-target";
import { inlineMathPattern } from "./math-syntax";

/** The same Markdown as the text around it. */
const reader = parser.configure([GFM, sizedImageSyntax, bracketLinkSyntax]);

export type InlinePiece =
  | { kind: "code"; from: number; to: number; text: string }
  | { kind: "link"; from: number; to: number; label: string; url: string; title: string | null; pictures: string[] };

/**
 * The links and the code of `text`, in their order. A cell and a line are part of a paragraph, whatever they begin with;
 * `blocks` reads a text of its own, with lists and code blocks. A picture counts as a link to its file.
 */
export const inlinePieces = (text: string, blocks = false): InlinePiece[] => {
  if (!/[`\]<]/.test(text)) return [];
  const pieces: InlinePiece[] = [];
  const dividers: number[] = [];
  const shift = blocks ? 0 : 1;
  const source = blocks ? text : `a${text}`;
  const read = (from: number, to: number) => source.slice(from, to);
  const tree = reader.parse(source);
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
      if (name === "TableDelimiter") dividers.push(from);
      if (name !== "Link" && name !== "Image" && name !== "Autolink") return;
      const target = targetOf(node, read, tree);
      // A note is no picture.
      if (!target || (name === "Image" && parseNoteLink(target.url))) return;
      const pictures = node.getChildren("Image").flatMap((image) => targetOf(image, read, tree)?.url ?? []);
      pieces.push({ kind: "link", from, to, ...target, pictures });
      return false;
    },
  });
  if (!text.includes("$") && !text.includes("\\(")) return pieces;
  // A formula shows its signs, as it does in the text. It ends with its cell: `| $5 | [Plan](address) | $7 |` has none.
  const formulas = [...text.matchAll(inlineMathPattern())]
    .map(({ index, 0: { length } }) => ({ from: index, to: index + length }))
    .filter(({ from, to }) => !dividers.some((at) => from < at && at < to))
    .filter(({ from, to }) => !pieces.some((piece) => piece.kind === "code" && piece.from < to && from < piece.to));
  return pieces.filter((piece) => piece.kind === "code" || !formulas.some(({ from, to }) => piece.from < to && from < piece.to));
};

export type ReferenceUrls = {
  /** The address in the host of one of its notes or files; `null` where it has none. */
  resolve: (kind: "note" | "file", url: string) => string | null;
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
  inlinePieces(text, blocks).flatMap((piece) =>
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
