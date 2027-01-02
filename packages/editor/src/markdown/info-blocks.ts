import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import {
  type MarkdownInfoBlock,
  type MarkdownInfoBlockType,
  NOTICE_CARD_CLASSES,
  renderMarkdownInfoBlock,
  scanMarkdownInfoBlock,
} from "@k2b/ui";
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
import { drawItalics } from "./_lib/inline-syntax";
import { type LinkDefinitions, linkDefinitions } from "./_lib/link-target";
import { literalMarkdownLines, NOTEBOOK_DIRECTIVE_START, noticeQuotes, withoutQuoteSigns } from "./lib/markdown-context";
import { applyLigatures } from "./ligatures";
import type { MarkdownUrlOptions } from "./urls";

/** Optional inline presentation for an application with its own references. */
export type DecorateBody = {
  /** The body's HTML with the references drawn. The source starts at `from` in the note; the `>` of a quote are spaces in it. */
  html: (body: string, source: string, from: number) => string;
  /** Adds what a person can do with them once they are in the page. */
  connect: (body: HTMLElement) => void;
};

type InfoBlockData = {
  bodyFrom: number;
  type: MarkdownInfoBlockType;
  word?: string;
  title?: string;
  content: string;
  /** The content as it stands in the note from `bodyFrom` on, with spaces for the signs of a quote. */
  source: string;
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
  return drawItalics(escapeHtml(text + content.slice(at)).replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>"))
    .replace(/\n/g, "<br>")
    .replace(/\u0000PIECE(\d+)\u0000/g, (_match, index: string) => finished[Number(index)] ?? "");
};

/**
 * Where a place of the content stands in its source. Only the beginning of a line differs, so a place keeps its distance
 * from the end of its line. The places come in their order.
 */
const placesInSource = (content: string, source: string): ((at: number) => number) => {
  const [lines, written] = [content.split("\n"), source.split("\n")];
  let line = 0;
  let end = lines[0]!.length;
  let writtenEnd = written[0]!.length;
  return (at) => {
    while (at > end) {
      line++;
      end += lines[line]!.length + 1;
      writtenEnd += written[line]!.length + 1;
    }
    return at - end + writtenEnd;
  };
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
    const { addresses, bodyFrom, content, source } = this.blockData;
    if (!this.urls) return [];
    const placeOf = placesInSource(content, source);
    return drawnReferences(content, referenceUrls(this.urls, addresses, this.locale), true).map(({ url, from }) => ({
      kind: "link",
      url,
      from: bodyFrom + placeOf(from),
    }));
  }

  override html() {
    const { addresses, bodyFrom, content, source, title, type, word } = this.blockData;
    const body = renderContent(content, this.urls ? referenceUrls(this.urls, addresses, this.locale) : null);
    // The shared callout with its type icon and tone colour, as in Book; the editor preview renders inline formatting only.
    const card = renderMarkdownInfoBlock({
      type,
      word,
      title,
      bodyHtml: applyLigatures(this.decorateBody?.html(body, source, bodyFrom) ?? body),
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
      other.blockData.word === this.blockData.word &&
      other.blockData.title === this.blockData.title &&
      other.blockData.content === this.blockData.content &&
      other.blockData.source === this.blockData.source &&
      sameAddresses(other.blockData.addresses, this.blockData.addresses)
    );
  }

  override ignoreEvent() {
    return true;
  }

  override get estimatedHeight() {
    // At 16px / 26px, count each title and unwrapped body line, plus 32px padding, 2px border and a 4px title gap.
    // The icon sits beside the text and adds no height. A wrapped line measures taller; CodeMirror corrects the height once the notice renders.
    const { content, title, type, word } = this.blockData;
    // A word other than the five types is the heading of a notice without a title.
    const heading = title || (word && renderMarkdownInfoBlock({ type, word, bodyHtml: "" }).includes(NOTICE_CARD_CLASSES.title));
    const lines = content.split("\n").length + (heading ? 1 : 0);
    return lines * 26 + 34 + (heading ? 4 : 0);
  }
}

/** The body of a quote's notice, where each line without a `>` stands as the person wrote it. */
const bodyAsWritten = (body: string, written: string): string => {
  const lines = written.split("\n");
  return body
    .split("\n")
    .map((line, index) => (/^ {0,3}>/.test(lines[index]!) ? line : lines[index]!))
    .join("\n");
};

/**
 * The notices of a note, in both forms, from the same reader as the book view: a `:::` notice ends at its own `:::`,
 * a quote ends where Markdown ends it, and code or list content stays source.
 */
export const noticesIn = (text: string) => {
  if (!/:::|\[!/.test(text)) return [];
  const literal = literalMarkdownLines(text);
  const quotes = noticeQuotes(text);
  const found: { from: number; to: number; bodyFrom: number; notice: MarkdownInfoBlock; source: string }[] = [];
  let from = 0;
  for (const [index, line] of text.split("\n").entries()) {
    const notice = literal.has(index)
      ? undefined
      : NOTEBOOK_DIRECTIVE_START.test(line)
        ? scanMarkdownInfoBlock(text.slice(from))
        : quotes.get(from);
    if (notice?.closed) {
      const block = text.slice(from, from + notice.length).replace(/\n$/, "");
      const written = block.slice(line.length + 1);
      const quote = notice.word !== undefined;
      const source = quote ? withoutQuoteSigns(written) : notice.body;
      const body = quote ? bodyAsWritten(notice.body, written) : notice.body;
      const bodyFrom = from + line.length + 1 + source.length - source.trimStart().length;
      found.push({ from, to: from + block.length, bodyFrom, notice: { ...notice, body }, source: source.trim() });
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

  for (const { from, to, bodyFrom, notice, source } of notices) {
    const sourceVisibleStart = state.doc.lineAt(Math.max(from - 1, 0)).from;
    const sourceVisibleEnd = state.doc.lineAt(Math.min(to + 1, state.doc.length)).to;
    ranges.push({ from: sourceVisibleStart, to: sourceVisibleEnd });

    // Cursor is inside the block → don't render the widget so the user
    // can edit the raw markers.
    if (selectionIntersectsRange(cursor, sourceVisibleStart, sourceVisibleEnd)) continue;

    const { type, word, title, body } = notice;
    const blockData = { type, word, title, content: body.trim(), source, bodyFrom, addresses };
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
