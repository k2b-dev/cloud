import { syntaxTree } from "@codemirror/language";
import type { EditorState, Extension, Range } from "@codemirror/state";
import { RangeSet } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { type CursorZoneState, cursorZoneStateField, revealedSelection, selectionIntersectsRange } from "./_lib/cursor-zone-field";
import { picturesIn } from "./_lib/link-target";
import { drawnLink } from "./_lib/link-widget";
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

      // The signs of a link around a picture stay text. Only the picture is drawn (`imageExtension`).
      if (picturesIn(node).length) return;
      const widget = drawnLink(state, node, options);
      if (widget) decorations.push(Decoration.replace({ widget }).range(from, to));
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
