import { isolateHistory } from "@codemirror/commands";
import { serializeGeoDocument } from "@k2b/cloud/geo/document";
import { type BlockPreviewOptions, type BlockPreviewResult, createBlockPreviews } from "@k2b/editor/markdown";
import { extractNotebookDirectiveRanges } from "@k2b/editor/markdown/lib/query-blocks";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../../[id]/_components/sidebar/workspace-events";
import { enhanceNotebookMaps } from "../notebook-maps";
import { notebookBlockDrawing } from "./query-block-drawing";

export type { BlockPreviewResult };

export function createQueryBlockPreviews(
  options: Omit<BlockPreviewOptions, "source" | "charts" | "messages" | "subscribe" | "placeholder" | "enhance"> & {
    notebookId: string;
    noteId: string;
  },
) {
  return createBlockPreviews({
    ...options,
    source: () => `${options.notebookId}/${options.noteId}`,
    ...notebookBlockDrawing(options.notebookId),
    subscribe: ({ invalidate, active }) => {
      const handle = (raw: Event) => {
        const detail = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        if (detail.event.notebookId !== options.notebookId || !active()) return;
        if (detail.event.type === "note.comments.changed" || detail.event.type === "note.favorite.changed") return;
        detail.cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, handle);
      return () => window.removeEventListener(WORKSPACE_EVENT, handle);
    },
    enhance: (content, view, range, locale, source) => {
      let currentSource = source;
      return enhanceNotebookMaps(
        content,
        locale,
        view.state.readOnly
          ? undefined
          : (_previous, next) => {
              if (view.state.readOnly) return false;
              const matches = extractNotebookDirectiveRanges(view.state.doc.toString()).filter(
                (block) => block.type === "map" && block.from === range.from && view.state.sliceDoc(block.from, block.to) === currentSource,
              );
              if (matches.length !== 1) return false;
              const block = matches[0]!;
              const insert = serializeGeoDocument(next);
              view.dispatch({
                changes: { from: block.from, to: block.to, insert },
                annotations: isolateHistory.of("full"),
                userEvent: "input.block",
              });
              currentSource = insert;
              return true;
            },
        true,
      );
    },
  });
}
