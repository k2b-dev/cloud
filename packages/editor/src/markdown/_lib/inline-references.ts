/** Links, files and code in a text that is drawn as one piece, such as a table cell or a notice. */
import { markdownLinkReference, renderMarkdownLink } from "@k2b/ui";
import { gfm } from "@k2b/ui/text-editor/model";
import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/markdown";
import { sizedImageSyntax } from "../image-syntax";
import { parseNoteLink } from "../lib/heading-anchors";
import { bracketLinkSyntax } from "../link-syntax";
import { extractAttachmentId, isSafeMarkdownUrl } from "../urls";
import { escapeHtml } from "./escape-html";
import { definitionsIn, type NamedAddress, namesOwnContent, picturesIn, targetOf } from "./link-target";

/** The same Markdown as the text around it. */
const reader = parser.configure([gfm, sizedImageSyntax, bracketLinkSyntax]);

export type InlinePiece =
  | { kind: "code"; from: number; to: number; text: string }
  | { kind: "link"; from: number; to: number; label: string; url: string; title: string | null; pictures: (string | null)[] };

/**
 * The links and the code of `text`, in their order. A cell and a line are part of a paragraph, whatever they begin with;
 * `blocks` reads a text of its own, with lists and code blocks. A picture counts as a link to its file. `pictures` are the
 * addresses of those in the name of a link. `named` finds the address of a word that stands elsewhere in the note. A formula
 * is source here, so a link between two "$" is a link.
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
      const pictures = name === "Link" ? picturesIn(node).map((image) => targetOf(image, read, address)?.url ?? null) : [];
      pieces.push({ kind: "link", from, to, ...target, pictures });
      return false;
    },
  });
  return pieces;
};

/** Stands in place of a sign that `lineOfLink` takes away. No note holds this character. */
export const HIDDEN = "\u0003";
const MARKS = new Set(["CodeMark", "EmphasisMark", "StrikethroughMark", "LinkMark", "LinkLabel", "LinkTitle", "URL"]);
const MARKED = new Set(["InlineCode", "Emphasis", "StrongEmphasis", "Strikethrough", "Link", "Image"]);

/**
 * The line of `text` with the link at `at`, or its lines if its name goes on in the next one. A line says nothing about
 * what began before it, so words in a comment and the marks of what another line begins or ends are `HIDDEN` here.
 */
export const lineOfLink = (text: string, at: number): { from: number; line: string } => {
  const lineStart = (place: number) => text.lastIndexOf("\n", place - 1) + 1;
  const lineEnd = (place: number) => (text.indexOf("\n", place) + 1 || text.length + 1) - 1;
  const tree = reader.parse(text);
  let [from, to] = [lineStart(at), lineEnd(at)];
  for (let node: SyntaxNode | null = tree.resolveInner(at, 1); node; node = node.parent)
    if (node.name === "Link") [from, to] = [lineStart(node.from), lineEnd(node.to)];
  let line = text.slice(from, to).replaceAll("\n", " ");
  tree.iterate({
    from,
    to,
    enter: ({ name, from: start, to: end, node: { parent } }) => {
      const goesOn = (span: { from: number; to: number } | null) => span !== null && (span.from < from || to < span.to);
      const isHidden =
        name === "Comment" ||
        (name === "HTMLTag" ? goesOn({ from: start, to: end }) : MARKS.has(name) && MARKED.has(parent!.name) && goesOn(parent));
      if (!isHidden) return;
      const [first, last] = [Math.max(start, from) - from, Math.min(end, to) - from];
      if (first < last) line = line.slice(0, first) + HIDDEN.repeat(last - first) + line.slice(last);
    },
  });
  return { from, line };
};

export type ReferenceUrls = {
  /** The address in the host of one of its notes or files; `null` where it has none. */
  resolve: (kind: "note" | "file", url: string) => string | null;
  named?: NamedAddress;
  locale?: string;
};

type LinkPiece = Extract<InlinePiece, { kind: "link" }>;

/**
 * The link as rendered Markdown shows it, a picture as a link to its file; `null` where the text stays as it is written, as
 * a link around a picture does.
 */
export const pieceHtml = (piece: LinkPiece, urls: ReferenceUrls): string | null => (piece.pictures.length ? null : linkHtml(piece, urls));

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

/**
 * The addresses of the links that `pieceHtml` draws in `text`, each with its place. A link around pictures counts with them,
 * as in the text around (`linkedPicturesExtension`).
 */
export const drawnReferences = (text: string, urls: ReferenceUrls, blocks = false): { url: string; from: number }[] =>
  inlinePieces(text, { blocks, named: urls.named }).flatMap((piece) =>
    piece.kind === "link"
      ? [linkHtml(piece, urls) && piece.url, ...piece.pictures.filter((url) => url && extractAttachmentId(url))].flatMap((url) =>
          url ? { url, from: piece.from } : [],
        )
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
