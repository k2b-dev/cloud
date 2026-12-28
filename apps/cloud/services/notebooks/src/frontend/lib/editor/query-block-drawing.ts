import type { BlockPreviewPlaceholder, BlockPreviewRange } from "@k2b/editor/markdown";
import { highlight } from "@k2b/stdlib";
import { notebookChartOptions } from "../../../lib/chart-options";
import { parseNotebookMapBlocks, renderNotebookMapFigure } from "../../../lib/map-blocks";
import { queryBlockMessages } from "./query-block-messages";

/** How the editor and the page's early view draw query, contents, chart and map blocks. */
export const notebookBlockDrawing = (notebookId: string) => ({
  charts: notebookChartOptions,
  messages: (locale: string) => queryBlockMessages.resolve([locale]).t,
  placeholder: (block: BlockPreviewRange, source: string, locale: string, readOnly: boolean): BlockPreviewPlaceholder | null => {
    const map = block.type === "map" ? (parseNotebookMapBlocks(source).blocks[0]?.document ?? null) : null;
    if (!map) return null;
    const search = !readOnly && (!map.route || map.pins.length);
    return {
      key: source,
      title: map.title,
      // The block's frame, its row of controls and the title; then the map itself, which is lower on a phone (app.css).
      get estimatedHeight() {
        const phone = window.innerWidth <= 600;
        const frame = 82 + 30 + 10;
        return map.route && !map.pins.length
          ? frame + (phone ? 200 : 240)
          : frame + (search ? 38 + 10 : 0) + (phone ? 230 : 320) + 10 + 176;
      },
      // The authorized canonical response alone mounts map requests/edit controls.
      html: (status) => {
        let html = renderNotebookMapFigure(map, { locale, notebookId });
        if (search)
          html = html.replace(
            /<div class="notebook-map__body"[^>]*>/,
            (body) => `${body}<div class="notebook-map__search-placeholder" aria-hidden="true"></div>`,
          );
        return html.replace(/(class="notebook-map__placeholder"[^>]*>)[^<]*/, (_match, start: string) => start + highlight.escape(status));
      },
    };
  },
});
