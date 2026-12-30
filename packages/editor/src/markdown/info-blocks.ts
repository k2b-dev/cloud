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
import { literalMarkdownLines, NOTEBOOK_DIRECTIVE_START } from "./lib/markdown-context";
import { applyLigatures } from "./ligatures";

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
    const { bodyFrom, content, title, type } = this.blockData;
    const body = renderContent(content);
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
      other.blockData.title === this.blockData.title &&
      other.blockData.content === this.blockData.content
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
const findInfoBlocks = (state: EditorState, locale: string, decorateBody?: DecorateBody): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;
  const text = state.doc.toString();
  if (!text.includes(":::")) return { decorations: Decoration.none, atomicDecorations: Decoration.none, ranges };
  const literal = literalMarkdownLines(text);

  for (let number = 1; number <= state.doc.lines; number++) {
    const opener = state.doc.line(number);
    if (!NOTEBOOK_DIRECTIVE_START.test(opener.text) || literal.has(number - 1)) continue;
    const notice = scanMarkdownInfoBlock(text.slice(opener.from));
    if (!notice?.closed) continue;
    const blockLines = text
      .slice(opener.from, opener.from + notice.length)
      .replace(/\n$/, "")
      .split("\n");
    const blockStart = opener.from;
    const blockEnd = state.doc.line(number + blockLines.length - 1).to;
    const sourceVisibleStart = state.doc.lineAt(Math.max(blockStart - 1, 0)).from;
    const sourceVisibleEnd = state.doc.lineAt(Math.min(blockEnd + 1, state.doc.length)).to;
    ranges.push({ from: sourceVisibleStart, to: sourceVisibleEnd });

    // Cursor is inside the block → don't render the widget so the user
    // can edit the raw `:::xxx` markers.
    if (selectionIntersectsRange(cursor, sourceVisibleStart, sourceVisibleEnd)) continue;

    const bodyFrom = opener.to + 1 + notice.body.length - notice.body.trimStart().length;
    const blockData = { type: notice.type, title: notice.title, content: notice.body.trim(), bodyFrom };
    decorations.push(
      Decoration.replace({
        widget: new InfoBlockWidget(blockData, blockStart, locale, decorateBody),
        block: true,
      }).range(blockStart, blockEnd),
    );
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
