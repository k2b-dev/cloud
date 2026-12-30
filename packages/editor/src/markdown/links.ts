import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { type CursorZoneState, cursorZoneStateField, revealedSelection, selectionIntersectsRange } from "./_lib/cursor-zone-field";
import { drawnLink } from "./_lib/link-widget";
import { drawnPictures } from "./images";
import type { MarkdownUrlOptions } from "./urls";

const findLinks = (state: EditorState, options: MarkdownUrlOptions): CursorZoneState => {
  const decorations: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const cursor = revealedSelection(state)?.main;

  syntaxTree(state).iterate({
    enter: ({ name, from, to, node }) => {
      if (name !== "Link" && name !== "Autolink") return;
      ranges.push({ from, to });
      if (selectionIntersectsRange(cursor, from, to)) return;

      const widget = drawnLink(state, node, options);
      // Only the pictures in the name of a link are drawn (`imageExtension`). The signs of the link around them stay text.
      if (widget && !drawnPictures(state, node, options).length) decorations.push(Decoration.replace({ widget }).range(from, to));
    },
  });

  return {
    decorations: decorations.length > 0 ? RangeSet.of(decorations, true) : Decoration.none,
    ranges,
  };
};

export const linksExtension = (options: MarkdownUrlOptions = {}): Extension => {
  const stateField = cursorZoneStateField((state) => findLinks(state, options));

  const theme = EditorView.theme({
    ".cm-link-open": {
      cursor: "pointer",
    },
  });

  return [stateField, theme];
};
