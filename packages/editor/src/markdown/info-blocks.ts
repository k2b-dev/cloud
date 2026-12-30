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
import { HtmlWidget } from "./_lib/html-widget";
import { literalMarkdownLines, withoutQuoteSigns } from "./lib/markdown-context";
import { applyLigatures } from "./ligatures";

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
};

const escapeHtml = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const renderContent = (content: string): string => {
  const codeSpans: string[] = [];
  return escapeHtml(content)
    .replace(/`([^`]+)`/g, (_match, body: string) => {
      const index = codeSpans.push(`<code class="not-dark:bg-black/10 dark:bg-white/10 px-1 py-0.5 rounded text-sm">${body}</code>`) - 1;
      return `\u0000CODE${index}\u0000`;
    })
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
    .replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, "<em>$1</em>")
    .replace(/\n/g, "<br>")
    .replace(/\u0000CODE(\d+)\u0000/g, (_match, index: string) => codeSpans[Number(index)] ?? "");
};

class InfoBlockWidget extends HtmlWidget {
  constructor(
    private blockData: InfoBlockData,
    private fromPos: number,
    private locale: string,
    private decorateBody?: DecorateBody,
  ) {
    super();
  }

  override html() {
    const { bodyFrom, content, source, title, type, word } = this.blockData;
    const body = renderContent(content);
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
    if (body) this.decorateBody?.connect(body);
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
      other.blockData.source === this.blockData.source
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

/** A line that may open a notice. `literalMarkdownLines` counts every line of an ordinary quote as literal. */
const NOTICE_START = /^ {0,3}(?::::|>)/;

/**
 * The notices of a note, in both forms, from the same reader as the book view: a `:::` notice ends at its own `:::`,
 * a quote ends where Markdown ends it, and code or list content stays source.
 */
const noticesIn = (text: string) => {
  if (!/:::|\[!/.test(text)) return [];
  const literal = literalMarkdownLines(text);
  const found: { from: number; to: number; data: InfoBlockData }[] = [];
  let from = 0;
  for (const [index, line] of text.split("\n").entries()) {
    const notice = NOTICE_START.test(line) && !literal.has(index) ? scanMarkdownInfoBlock(text.slice(from)) : null;
    if (notice?.closed) {
      const block = text.slice(from, from + notice.length).replace(/\n$/, "");
      const below = block.slice(line.length + 1);
      const source = notice.word === undefined ? notice.body : withoutQuoteSigns(below);
      const { type, word, title } = notice;
      const bodyFrom = from + line.length + 1 + source.length - source.trimStart().length;
      found.push({
        from,
        to: from + block.length,
        data: { type, word, title, content: notice.body.trim(), source: source.trim(), bodyFrom },
      });
    }
    from += line.length + 1;
  }
  return found;
};

const findInfoBlocks = (state: EditorState, locale: string, decorateBody?: DecorateBody): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;

  for (const { from, to, data } of noticesIn(state.doc.toString())) {
    const sourceVisibleStart = state.doc.lineAt(Math.max(from - 1, 0)).from;
    const sourceVisibleEnd = state.doc.lineAt(Math.min(to + 1, state.doc.length)).to;
    ranges.push({ from: sourceVisibleStart, to: sourceVisibleEnd });

    // Cursor is inside the block → don't render the widget so the user
    // can edit the raw markers.
    if (selectionIntersectsRange(cursor, sourceVisibleStart, sourceVisibleEnd)) continue;

    decorations.push(Decoration.replace({ widget: new InfoBlockWidget(data, from, locale, decorateBody), block: true }).range(from, to));
  }

  const set = decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none;
  return { decorations: set, atomicDecorations: set, ranges };
};

/** `locale` names an untitled notice's type for screen readers; sighted readers see its type icon and tone tint. */
export const infoBlocksExtension = (locale: string, decorateBody?: DecorateBody): Extension => {
  // Container context anywhere above a notice decides whether it renders, so
  // every document change rescans, like the query and table-of-contents blocks.
  const stateField = cursorZoneStateField((state) => findInfoBlocks(state, locale, decorateBody));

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
