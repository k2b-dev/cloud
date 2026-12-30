import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import { type MarkdownInfoBlockType, NOTICE_CARD_CLASSES, renderMarkdownInfoBlock, scanMarkdownInfoBlock } from "@k2b/ui";
import {
  type CursorZoneState,
  cursorZoneStateField,
  placeMarkdownCaret,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { drawnBlockKeys } from "./_lib/drawn-blocks";
import { type DrawnPart, HtmlWidget } from "./_lib/html-widget";
import { connectReferences, drawnReferences, inlinePieces, pieceHtml, type ReferenceUrls } from "./_lib/inline-references";
import { type LinkDefinitions, linkDefinitions } from "./_lib/link-target";
import { literalMarkdownLines, NOTEBOOK_DIRECTIVE_START } from "./lib/markdown-context";
import { applyLigatures } from "./ligatures";
import type { MarkdownUrlOptions } from "./urls";

/** Optional inline presentation for an application with its own references. */
export type DecorateBody = {
  /** The body's HTML with the references drawn. The source starts at `from` in the note. */
  html: (body: string, source: string, from: number) => string;
  /** Adds what a person can do with them once they are in the page. */
  connect: (body: HTMLElement) => void;
};

type InfoBlockData = {
  bodyFrom: number;
  type: MarkdownInfoBlockType;
  title?: string;
  content: string;
  /** The addresses of the note that a link of the notice may name by a word. */
  addresses: LinkDefinitions;
};

const sameAddresses = (one: LinkDefinitions, other: LinkDefinitions) =>
  one === other ||
  (one.size === other.size && [...one].every(([word, { url, title }]) => other.get(word)?.url === url && other.get(word)?.title === title));

const escapeHtml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const referenceUrls = (urls: MarkdownUrlOptions, addresses: LinkDefinitions, locale: string): ReferenceUrls => ({
  named: (word) => addresses.get(word),
  resolve: (_kind, url) => urls.resolveUrl?.("link", url) ?? null,
  locale,
});

/** `urls` draws the links and files of the body too; a host without one keeps them as they are written. */
const renderContent = (content: string, urls: ReferenceUrls | null): string => {
  const finished: string[] = [];
  const stash = (html: string) => `\u0000PIECE${finished.push(html) - 1}\u0000`;
  let text = "";
  let at = 0;
  for (const piece of inlinePieces(content, { blocks: true, named: urls?.named })) {
    const html =
      piece.kind === "code"
        ? `<code class="not-dark:bg-black/10 dark:bg-white/10 px-1 py-0.5 rounded text-sm">${escapeHtml(piece.text).replace(/\n/g, "<br>")}</code>`
        : urls && pieceHtml(piece, urls);
    if (html === null) continue;
    text += content.slice(at, piece.from) + stash(html);
    at = piece.to;
  }
  return escapeHtml(text + content.slice(at))
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>")
    .replace(/\n/g, "<br>")
    .replace(/\u0000PIECE(\d+)\u0000/g, (_match, index: string) => finished[Number(index)] ?? "");
};

class InfoBlockWidget extends HtmlWidget {
  constructor(
    private blockData: InfoBlockData,
    private fromPos: number,
    private locale: string,
    private decorateBody?: DecorateBody,
    private urls?: MarkdownUrlOptions,
  ) {
    super();
  }

  override drawn(): DrawnPart[] {
    const { addresses, bodyFrom, content } = this.blockData;
    if (!this.urls) return [];
    return drawnReferences(content, referenceUrls(this.urls, addresses, this.locale), true).map(({ url, from }) => ({
      kind: "link",
      url,
      from: bodyFrom + from,
    }));
  }

  override html() {
    const { addresses, bodyFrom, content, title, type } = this.blockData;
    const body = renderContent(content, this.urls ? referenceUrls(this.urls, addresses, this.locale) : null);
    // The shared callout with its type icon and tone colour, as in Book; the editor preview renders inline formatting only.
    const card = renderMarkdownInfoBlock({
      type,
      title,
      bodyHtml: applyLigatures(this.decorateBody?.html(body, content, bodyFrom) ?? body),
      locale: this.locale,
    });
    return `<div class="cm-notice-card-widget cursor-pointer" contenteditable="false" tabindex="0">${card}</div>`;
  }

  protected override connect(container: HTMLElement, view: EditorView) {
    container.onmousedown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      view.dispatch({ selection: { anchor: this.fromPos }, scrollIntoView: true, effects: placeMarkdownCaret.of() });
      view.focus();
    };
    container.ondblclick = (event) => {
      event.stopPropagation();
    };
    const body = container.querySelector<HTMLElement>(`.${NOTICE_CARD_CLASSES.body}`);
    if (!body) return;
    connectReferences(body, this.urls?.openLink);
    this.decorateBody?.connect(body);
  }

  override eq(other: WidgetType) {
    return (
      other instanceof InfoBlockWidget &&
      other.fromPos === this.fromPos &&
      other.locale === this.locale &&
      other.decorateBody === this.decorateBody &&
      other.blockData.bodyFrom === this.blockData.bodyFrom &&
      other.blockData.type === this.blockData.type &&
      other.blockData.title === this.blockData.title &&
      other.blockData.content === this.blockData.content &&
      sameAddresses(other.blockData.addresses, this.blockData.addresses)
    );
  }

  override ignoreEvent() {
    return true;
  }

  override get estimatedHeight() {
    // At 16px / 26px, count each title and unwrapped body line, plus 32px padding, 2px border and a 4px title gap.
    // The icon sits beside the text and adds no height. A wrapped line measures taller; CodeMirror corrects the height once the notice renders.
    const lines = this.blockData.content.split("\n").length + (this.blockData.title ? 1 : 0);
    return lines * 26 + 34 + (this.blockData.title ? 4 : 0);
  }
}

/** Finds notices with the same block scanner as the book view, so every
 *  directive ends at its own `:::` and code or list content stays source. */
export const noticesIn = (text: string) => {
  if (!text.includes(":::")) return [];
  const literal = literalMarkdownLines(text);
  const found: { from: number; to: number; bodyFrom: number; notice: NonNullable<ReturnType<typeof scanMarkdownInfoBlock>> }[] = [];
  let from = 0;
  for (const [index, line] of text.split("\n").entries()) {
    const notice = NOTEBOOK_DIRECTIVE_START.test(line) && !literal.has(index) ? scanMarkdownInfoBlock(text.slice(from)) : null;
    if (notice?.closed) {
      const to = from + text.slice(from, from + notice.length).replace(/\n$/, "").length;
      const bodyFrom = from + line.length + 1 + notice.body.length - notice.body.trimStart().length;
      found.push({ from, to, bodyFrom, notice });
    }
    from += line.length + 1;
  }
  return found;
};

const findInfoBlocks = (state: EditorState, locale: string, decorateBody?: DecorateBody, urls?: MarkdownUrlOptions): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;
  const notices = noticesIn(state.doc.toString());
  if (!notices.length) return { decorations: Decoration.none, atomicDecorations: Decoration.none, ranges };
  const addresses = linkDefinitions(state);

  for (const { from, to, bodyFrom, notice } of notices) {
    const sourceVisibleStart = state.doc.lineAt(Math.max(from - 1, 0)).from;
    const sourceVisibleEnd = state.doc.lineAt(Math.min(to + 1, state.doc.length)).to;
    ranges.push({ from: sourceVisibleStart, to: sourceVisibleEnd });

    // Cursor is inside the block → don't render the widget so the user
    // can edit the raw `:::xxx` markers.
    if (selectionIntersectsRange(cursor, sourceVisibleStart, sourceVisibleEnd)) continue;

    const blockData = { type: notice.type, title: notice.title, content: notice.body.trim(), bodyFrom, addresses };
    decorations.push(
      Decoration.replace({
        widget: new InfoBlockWidget(blockData, from, locale, decorateBody, urls),
        block: true,
      }).range(from, to),
    );
  }

  const set = decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none;
  return { decorations: set, atomicDecorations: set, ranges };
};

/**
 * `locale` names an untitled notice's type for screen readers; sighted readers see its type icon and tone tint. `urls`
 * leads the links and files of a notice to the host's own pages.
 */
export const infoBlocksExtension = (locale: string, decorateBody?: DecorateBody, urls?: MarkdownUrlOptions): Extension => {
  // Container context anywhere above a notice decides whether it renders, so
  // every document change rescans, like the query and table-of-contents blocks.
  const stateField = cursorZoneStateField((state) => findInfoBlocks(state, locale, decorateBody, urls));

  const theme = EditorView.theme({
    ".cm-notice-card-widget": {
      display: "block",
      margin: "0 !important",
      lineHeight: "1",
    },
    // Notices read at the note's text size, as in the Book.
    ".cm-notice-card-widget .k2b-notice-card": {
      fontSize: "inherit",
      lineHeight: "1.625",
    },
  });

  return [stateField, drawnBlockKeys({ drawn: (state) => state.field(stateField).decorations }), theme];
};
