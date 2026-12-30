import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { type CursorZoneState, cursorZoneStateField, revealedSelection, selectionIntersectsRange } from "./_lib/cursor-zone-field";
import { caretPlaces, drawInPlace, drawnBlockKeys, sourceZone } from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";
import { linkDefinitions, picturesIn, targetOf } from "./_lib/link-target";
import { drawnLink, LinkWidget } from "./_lib/link-widget";
import { parseSizedMarkdownImage } from "./lib/markdown-image";
import { isSafeMarkdownUrl, type MarkdownUrlOptions } from "./urls";

/** An address on another site; without a page, every absolute address is one. */
const isForeign = (url: string) => {
  const origin = typeof window === "undefined" ? "http://note.invalid" : window.location.origin;
  return new URL(url, origin).origin !== origin;
};

/** The box an image of this size takes once it is loaded: its 1 px border around it and at most 400 px high. */
const imageFrame = (size: { width: number; height: number }) => {
  const scale = Math.min(1, 398 / size.height);
  return { width: Math.max(1, Math.round(size.width * scale)) + 2, height: Math.max(1, Math.round(size.height * scale)) + 2 };
};

class ImageWidget extends HtmlWidget {
  constructor(
    /** The address as the text names it, and where it leads. */
    private ref: string,
    private url: string,
    private alt: string,
    private width: string | null,
    private height: string | null,
    private title: string | null,
    private options: MarkdownUrlOptions,
    /** The link around the picture, which takes the place of the caption. `below`: it stands below a later picture. */
    private link: LinkWidget | "below" | null,
  ) {
    super();
  }

  override drawn(state: EditorState, from: number): DrawnPart[] {
    return [...(this.link instanceof LinkWidget ? this.link.drawn(state, from) : []), { kind: "link", url: this.ref, from }];
  }

  override html() {
    const box = "cm-image-widget cursor-pointer";
    if (this.options.foreignImagesAsLinks && isForeign(this.url))
      return `<div class="${box}" contenteditable="false"><a href="${escapeHtml(this.url)}" target="_blank" rel="noopener noreferrer" class="k2b-text-link">${escapeHtml(this.alt || this.url)}</a></div>`;
    const sized = this.width || this.height;
    // The suffix reserves the image's place before it loads: width and height give the aspect ratio, a width alone its
    // width. The image never grows past the column; a height alone keeps the image's proportions inside that height.
    const known = sized ? undefined : this.options.imageSize?.(this.url);
    const frame = known && imageFrame(known);
    const attributes = [
      // Drop the `max-h-[400px]` cap when an explicit size is requested so
      // the user's `=WxH` actually wins.
      `class="block ${sized ? "" : "max-h-[400px] "}rounded border not-dark:border-gray-200 dark:border-gray-700"`,
      `src="${escapeHtml(this.url)}" alt="${escapeHtml(this.alt)}"`,
      this.title === null ? "" : `title="${escapeHtml(this.title)}"`,
      'loading="lazy"',
      this.width ? `width="${escapeHtml(this.width)}"` : "",
      this.height ? `height="${escapeHtml(this.height)}"` : "",
      `style="max-width: 100%; ${
        this.height && !this.width
          ? `height: ${escapeHtml(this.height)}px; object-fit: contain`
          : frame
            ? `height: auto; width: ${frame.width}px; aspect-ratio: ${frame.width} / ${frame.height}`
            : "height: auto"
      }"`,
    ];
    const words = this.link === "below" ? "" : (this.link?.html() ?? escapeHtml(this.alt));
    const caption = words ? `<figcaption class="text-sm not-dark:text-gray-500 dark:text-gray-400 mt-2 italic">${words}</figcaption>` : "";
    return `<div class="${box}" contenteditable="false" tabindex="0"><figure class="flex flex-col items-start max-w-full"><img ${attributes.filter(Boolean).join(" ")}>${caption}</figure></div>`;
  }

  protected override connect(container: HTMLElement, view: EditorView) {
    const link = container.querySelector<HTMLElement>("figcaption > *");
    if (link && this.link instanceof LinkWidget) this.link.connect(link, view);
    const drawn = container.querySelector("img");
    if (!drawn) return;
    const loaded = this.options.loadedImage?.(this.url);
    if (loaded) {
      for (const { name, value } of drawn.attributes) if (name !== "src" && name !== "loading") loaded.setAttribute(name, value);
      drawn.replaceWith(loaded);
    }
    const img = loaded ?? drawn;
    // Click → an attachment opens in the lightbox, any other image keeps the
    // download confirm. Stop propagation so CM doesn't reposition the cursor
    // (consistent with the file-pill widget).
    const open = () => {
      if (this.options.openImage) this.options.openImage(img, this.url, this.alt);
      else window.open(this.url, "_blank", "noopener,noreferrer");
    };
    container.onmousedown = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    container.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      open();
    };
    container.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      e.stopPropagation();
      open();
    };
  }

  override eq(other: WidgetType) {
    return (
      other instanceof ImageWidget &&
      other.url === this.url &&
      other.alt === this.alt &&
      other.width === this.width &&
      other.height === this.height &&
      other.title === this.title &&
      (other.link === this.link || (this.link instanceof LinkWidget && other.link instanceof LinkWidget && other.link.eq(this.link)))
    );
  }

  override ignoreEvent(event: Event) {
    return event.type !== "mousedown";
  }
}

/** The picture a node of the tree draws; `null` where the text stays as it is written. */
const drawnImage = (
  state: EditorState,
  node: SyntaxNode,
  options: MarkdownUrlOptions,
  link: LinkWidget | "below" | null,
): ImageWidget | null => {
  const target = targetOf(
    node,
    (from, to) => state.sliceDoc(from, to),
    (word) => linkDefinitions(state).get(word),
  );
  if (!target) return null;
  const { label, title, url } = target;
  const sized = parseSizedMarkdownImage(state.sliceDoc(node.from, node.to));
  const width = sized?.width == null ? null : String(sized.width);
  const height = sized?.height == null ? null : String(sized.height);
  const resolvedUrl = options.resolveUrl?.("image", url) ?? url;
  // Only script of this document can create a blob: URL, so a host may hand one over for a locally stored image;
  // the same URL typed into the text stays source.
  const hostBlob = resolvedUrl !== url && resolvedUrl.startsWith("blob:");
  if (!hostBlob && !isSafeMarkdownUrl(resolvedUrl)) return null;
  return new ImageWidget(url, resolvedUrl, label, width, height, title, options, link);
};

/** The pictures a link draws above its name. One that stays as it is written is only a word of that name. */
export const drawnPictures = (state: EditorState, link: SyntaxNode, options: MarkdownUrlOptions): SyntaxNode[] =>
  picturesIn(link).filter((image) => drawnImage(state, image, options, null));

/** Source-byte ranges of every Image node (incl. the next-line
 *  source-visible extension). Drives the cursor-zone rebuild gate. */
const findMarkdownImages = (state: EditorState, options: MarkdownUrlOptions): CursorZoneState => {
  const blocks: Range<Decoration>[] = [];
  const edges: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;

  syntaxTree(state).iterate({
    enter: ({ name, node }) => {
      if (name !== "Link" && name !== "Image") return;
      const link = name === "Link" ? drawnLink(state, node, options) : null;
      const pictures = link ? drawnPictures(state, node, options) : [];
      if (name === "Link" && !pictures.length) return;

      // A caret in the lines beside a picture shows its source. A picture in a link stands between the signs of the link, so
      // there only the lines of the link count.
      const beside = link ? 0 : 1;
      const from = state.doc.lineAt(Math.max(node.from - beside, 0)).from;
      const to = state.doc.lineAt(Math.min(node.to + beside, state.doc.length)).to;
      ranges.push({ from, to });
      if (link) ranges.push(...caretPlaces(state, [sourceZone(state, node.from, node.to)]));
      if (selectionIntersectsRange(cursor, from, to)) return false;

      if (!link) {
        const widget = drawnImage(state, node, options, null);
        if (widget) blocks.push(Decoration.replace({ widget, block: true }).range(node.from, node.to));
        return false;
      }
      // The pictures of a link stand for the whole link: one below the other, and the link as the caption of the last.
      for (const [index, image] of pictures.entries()) {
        const next = pictures[index + 1];
        const widget = drawnImage(state, image, options, next ? "below" : link);
        if (!widget) continue;
        const drawn = drawInPlace(state, widget, index ? image.from : node.from, next?.from ?? node.to, "whole");
        blocks.push(drawn.block);
        edges.push(...drawn.edges);
      }
      return false;
    },
  });

  return {
    decorations: blocks.length > 0 ? RangeSet.of([...blocks, ...edges], true) : Decoration.none,
    atomicDecorations: blocks.length > 0 ? RangeSet.of(blocks, true) : Decoration.none,
    ranges,
  };
};

export const imageExtension = (options: MarkdownUrlOptions = {}): Extension => {
  const stateField = cursorZoneStateField((state) => findMarkdownImages(state, options));

  const theme = EditorView.theme({
    ".cm-image-widget": {
      display: "block",
      margin: "0 !important",
      lineHeight: "1",
    },
    ".cm-image-widget:focus": {
      outline: "2px solid var(--color-blue-500)",
      outlineOffset: "2px",
      borderRadius: "4px",
    },
  });

  // No view-level mousedown handler needed — the widget container swallows
  // its own clicks (preventDefault + stopPropagation in toDOM).
  return [stateField, drawnBlockKeys({ drawn: (state) => state.field(stateField).atomicDecorations ?? Decoration.none }), theme];
};
