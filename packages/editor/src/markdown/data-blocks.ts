import { type EditorState, type Extension, Prec, type Range, RangeSet, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from "@codemirror/view";
import {
  followBlocks,
  followRange,
  holdsDecorations,
  markdownEditorFocused,
  refreshesMarkdownDecorations,
  revealedRanges,
  revealedSelection,
  selectionIntersectsRange,
} from "./_lib/cursor-zone-field";
import { showBlockSource } from "./_lib/drawn-block";
import { extractDataBlocks, namedBlockBody, renderDataBlockHtml } from "./lib/named-blocks";
import { blockAnchorsDrawnElsewhere } from "./named-blocks";

type DataBlockRange = {
  from: number;
  to: number;
  widgetFrom: number;
  widgetTo: number;
};

type DataBlocksState = {
  decorations: DecorationSet;
  blockWidgetDecorations: DecorationSet;
  ranges: DataBlockRange[];
  revealed: string;
};

class DataBlockWidget extends WidgetType {
  constructor(
    private name: string | null,
    private body: string,
    /** Where the block starts behind its anchor line. */
    private offset: number,
  ) {
    super();
  }

  override toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "cm-data-block-widget";
    el.setAttribute("contenteditable", "false");
    el.innerHTML = renderDataBlockHtml(this.name, this.body);
    el.onmousedown = (event) => {
      event.preventDefault();
      event.stopPropagation();
      showBlockSource(view, el, this.offset);
    };
    el.ondblclick = (event) => {
      event.stopPropagation();
    };
    return el;
  }

  override eq(other: WidgetType) {
    return other instanceof DataBlockWidget && other.name === this.name && other.body === this.body && other.offset === this.offset;
  }

  override get estimatedHeight() {
    const rows = Math.max(1, this.body.split("\n").filter((line) => line.trim().length > 0).length);
    // 12px / 16px cells + 16px padding + divider per row; the anchor label (18px line), its margins and the outer
    // padding take just under 44px. Chromium and WebKit round the rows differently (one and two rows measured
    // 75.98 / 109.19px and 109.89px), so the base keeps the estimate at most 1px above both.
    return 43.95 + rows * 33;
  }

  override ignoreEvent() {
    return true;
  }
}

export const dataBlocksExtension = (): Extension => {
  const stateField = StateField.define<DataBlocksState>({
    create: scanDataBlocks,
    update(value, tr) {
      const refresh = refreshesMarkdownDecorations(tr);
      if (tr.docChanged) {
        const ranges = refresh ? null : followBlocks(tr, value.ranges, value.decorations);
        if (!ranges) return scanDataBlocks(tr.state);
        return {
          decorations: value.decorations.map(tr.changes),
          blockWidgetDecorations: value.blockWidgetDecorations.map(tr.changes),
          ranges: ranges.map((range) => {
            const widget = followRange(tr, { from: range.widgetFrom, to: range.widgetTo });
            return { ...range, widgetFrom: widget.from, widgetTo: widget.to };
          }),
          revealed: value.revealed,
        };
      }
      if (!refresh && (holdsDecorations(tr) || !tr.selection)) return value;
      return revealedRanges(tr.state, value.ranges) === value.revealed ? value : scanDataBlocks(tr.state);
    },
    provide(field) {
      return [
        // The data block widget draws its anchor label together with the block.
        blockAnchorsDrawnElsewhere.of("data"),
        EditorView.decorations.from(field, (value) => value.decorations),
        EditorView.atomicRanges.of((view) => view.state.field(field).blockWidgetDecorations),
      ];
    },
  });

  const navKeymap = Prec.highest(
    keymap.of([
      { key: "ArrowUp", run: (view) => navigateLine(view, stateField, -1, false) },
      { key: "Shift-ArrowUp", run: (view) => navigateLine(view, stateField, -1, true) },
      { key: "ArrowDown", run: (view) => navigateLine(view, stateField, 1, false) },
      { key: "Shift-ArrowDown", run: (view) => navigateLine(view, stateField, 1, true) },
    ]),
  );

  return [
    markdownEditorFocused,
    stateField,
    navKeymap,
    EditorView.theme({
      ".cm-data-block-widget": {
        display: "block",
        padding: "0.5rem 0",
        margin: "0 !important",
      },
      ".cm-data-block-widget .md-data-block": {
        margin: "0 !important",
      },
    }),
  ];
};

const scanDataBlocks = (state: EditorState): DataBlocksState => {
  const decorations: Range<Decoration>[] = [];
  const blockWidgetDecorations: Range<Decoration>[] = [];
  const ranges: DataBlockRange[] = [];
  const cursor = revealedSelection(state)?.main;
  const text = state.doc.toString();

  for (const block of extractDataBlocks(text)) {
    const prevLine = state.doc.lineAt(Math.max(block.handleStart - 1, 0));
    const nextLine = state.doc.lineAt(Math.min(block.blockEnd + 1, state.doc.length));
    const range = {
      from: prevLine.from,
      to: nextLine.to,
      widgetFrom: block.handleStart,
      widgetTo: block.blockEnd,
    };
    ranges.push(range);
    if (selectionIntersectsRange(cursor, range.from, range.to)) continue;
    const widgetDecoration = Decoration.replace({
      widget: new DataBlockWidget(block.name, namedBlockBody(text, block), block.blockStart - block.handleStart),
      block: true,
    }).range(block.handleStart, block.blockEnd);
    decorations.push(widgetDecoration);
    blockWidgetDecorations.push(widgetDecoration);
  }

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    blockWidgetDecorations: blockWidgetDecorations.length > 0 ? RangeSet.of(blockWidgetDecorations, true) : Decoration.none,
    ranges,
    revealed: revealedRanges(state, ranges),
  };
};

const isLineInBlockWidget = (state: DataBlocksState, from: number, to: number): DataBlockRange | null => {
  for (const range of state.ranges) {
    if (from > range.widgetTo || to < range.widgetFrom) continue;
    let isWidget = false;
    state.blockWidgetDecorations.between(range.widgetFrom, range.widgetTo, (decoFrom, decoTo) => {
      if (decoFrom === range.widgetFrom && decoTo === range.widgetTo) {
        isWidget = true;
        return false;
      }
      return undefined;
    });
    if (isWidget) return range;
  }
  return null;
};

const navigateLine = (view: EditorView, stateField: StateField<DataBlocksState>, dir: -1 | 1, extend: boolean): boolean => {
  const dataState = view.state.field(stateField, false);
  if (!dataState || dataState.ranges.length === 0) return false;

  const sel = view.state.selection.main;
  const head = sel.head;
  const caretLine = view.state.doc.lineAt(head);
  const caretCol = head - caretLine.from;

  let targetLineNumber = caretLine.number + dir;
  while (targetLineNumber >= 1 && targetLineNumber <= view.state.doc.lines) {
    const line = view.state.doc.line(targetLineNumber);
    const inside = isLineInBlockWidget(dataState, line.from, line.to);
    if (!inside) break;
    const widgetStartLine = view.state.doc.lineAt(inside.widgetFrom).number;
    const widgetEndLine = view.state.doc.lineAt(inside.widgetTo).number;
    targetLineNumber = dir < 0 ? widgetStartLine - 1 : widgetEndLine + 1;
  }

  if (targetLineNumber < 1) {
    view.dispatch({
      selection: extend ? { anchor: sel.anchor, head: 0 } : { anchor: 0 },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  }

  if (targetLineNumber > view.state.doc.lines) {
    const target = view.state.doc.length;
    view.dispatch({
      selection: extend ? { anchor: sel.anchor, head: target } : { anchor: target },
      scrollIntoView: true,
      userEvent: "select",
    });
    return true;
  }

  const targetLine = view.state.doc.line(targetLineNumber);
  const target = targetLine.from + Math.min(caretCol, targetLine.length);
  view.dispatch({
    selection: extend ? { anchor: sel.anchor, head: target } : { anchor: target },
    scrollIntoView: true,
    userEvent: "select",
  });
  return true;
};
