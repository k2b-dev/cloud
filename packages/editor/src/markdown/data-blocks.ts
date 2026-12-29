import { type EditorState, type Extension, type Range, RangeSet } from "@codemirror/state";
import { Decoration, EditorView, type WidgetType } from "@codemirror/view";
import { type CursorZoneState, cursorZoneStateField } from "./_lib/cursor-zone-field";
import {
  caretPlaces,
  connectDrawnBlock,
  drawInPlace,
  drawnFieldKeys,
  openSourceToggle,
  showsSource,
  sourceToggleHtml,
  sourceZone,
} from "./_lib/drawn-blocks";
import { escapeHtml } from "./_lib/escape-html";
import { HtmlWidget } from "./_lib/html-widget";
import { type DataBlock, extractDataBlocks, namedBlockBody, renderDataBlockHtml } from "./lib/named-blocks";
import { markdownMessages, pageLocale } from "./messages";
import { blockAnchorsDrawnElsewhere } from "./named-blocks";

class DataBlockWidget extends HtmlWidget {
  constructor(
    private block: DataBlock,
    private body: string,
    private locale: string,
  ) {
    super();
  }

  override html() {
    const { t } = markdownMessages.resolve([this.locale]);
    return `<div class="cm-data-block-widget" contenteditable="false" role="group" aria-label="${escapeHtml(t.data)}">${sourceToggleHtml(t.showSource)}${renderDataBlockHtml(this.block.name, this.body)}</div>`;
  }

  protected override connect(el: HTMLElement, view: EditorView) {
    connectDrawnBlock(el, view);
  }

  override eq(other: WidgetType) {
    return (
      other instanceof DataBlockWidget && other.block.name === this.block.name && other.body === this.body && other.locale === this.locale
    );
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

/** Draws data blocks. `locale` is the language of a block's name and button; without it, the page's. */
export const dataBlocksExtension = (locale = pageLocale()): Extension => {
  const stateField = cursorZoneStateField((state) => scanDataBlocks(state, locale));

  return [
    // The data block widget draws its anchor label together with the block.
    blockAnchorsDrawnElsewhere.of("data"),
    stateField,
    drawnFieldKeys(stateField),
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

const scanDataBlocks = (state: EditorState, locale: string): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const blocks: Range<Decoration>[] = [];
  const text = state.doc.toString();
  const sources = extractDataBlocks(text).map((block) => ({ block, from: block.handleStart, to: block.blockEnd }));

  for (const { block, from, to } of sources) {
    if (showsSource(state, sourceZone(state, from, to))) {
      decorations.push(...openSourceToggle(state, from, markdownMessages.resolve([locale]).t.showSource));
      continue;
    }
    const drawn = drawInPlace(state, new DataBlockWidget(block, namedBlockBody(text, block), locale), from, to);
    decorations.push(drawn.block, ...drawn.edges);
    blocks.push(drawn.block);
  }

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    atomicDecorations: blocks.length > 0 ? RangeSet.of(blocks, true) : Decoration.none,
    ranges: caretPlaces(
      state,
      sources.map(({ from, to }) => sourceZone(state, from, to)),
    ),
    sources: sources.map(({ from, to }) => ({ from, to })),
  };
};
