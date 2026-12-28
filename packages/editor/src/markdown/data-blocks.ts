import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { type BlockDrawing, drawnBlocks, noteText } from "./_lib/drawn-blocks";
import { extractDataBlocks, namedBlockBody, renderDataBlockHtml } from "./lib/named-blocks";
import { markdownMessages, pageLocale } from "./messages";
import { blockAnchorsDrawnElsewhere } from "./named-blocks";

class DataDrawing implements BlockDrawing {
  readonly className = "cm-data-block-widget";

  constructor(
    private readonly name: string | null,
    private readonly body: string,
  ) {}

  html() {
    return renderDataBlockHtml(this.name, this.body);
  }

  eq(other: DataDrawing) {
    return other.name === this.name && other.body === this.body;
  }

  get estimatedHeight() {
    const rows = Math.max(1, this.body.split("\n").filter((line) => line.trim().length > 0).length);
    // 12px / 16px cells + 16px padding + divider per row; the anchor label (18px line), its margins and the outer
    // padding take just under 44px. Chromium and WebKit round the rows differently (one and two rows measured
    // 75.98 / 109.19px and 109.89px), so the base keeps the estimate at most 1px above both.
    return 43.95 + rows * 33;
  }
}

/** Draws data blocks. `locale` is the language of a block's name and button; without it, the page's. */
export const dataBlocksExtension = (locale = pageLocale()): Extension => {
  const { data, showSource } = markdownMessages.resolve([locale]).t;
  const find = (state: EditorState) => {
    const text = noteText(state.doc);
    return extractDataBlocks(text).map((block) => ({
      from: block.handleStart,
      to: block.blockEnd,
      source: text.slice(block.handleStart, block.blockEnd),
      name: block.name ? `${data}: ${block.name}` : data,
      showSource,
      drawing: new DataDrawing(block.name, namedBlockBody(text, block)),
    }));
  };
  return [
    // The data block draws its anchor label together with the block.
    blockAnchorsDrawnElsewhere.of("data"),
    drawnBlocks({ find }),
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
