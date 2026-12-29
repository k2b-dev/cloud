import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap } from "@codemirror/commands";
import { bracketMatching, defaultHighlightStyle, foldKeymap, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { lintKeymap } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightSpecialChars,
  keymap,
  rectangularSelection,
} from "@codemirror/view";
import { SPECIAL_CHAR_REGEX } from "./_lib/inline-syntax";

// CodeMirror colors the selection in everything below a focused element. When the focus leaves the text for a table cell,
// the browser therefore styles the whole note again. Only the source of a table has elements below its focus.
const selection = drawSelection();
for (const module of EditorState.create({ extensions: selection }).facet(EditorView.styleModule)) {
  const rules = module.getRules().replace(":focus ::selection", ".k2b-ste-table-source ::selection");
  module.getRules = () => rules;
}

/**
 * Slightly modified version of the basic extensions provided by CodeMirror.
 * @see https://github.com/codemirror/basic-setup/blob/main/src/codemirror.ts
 */
export const basicExtensions: () => Extension = () => [
  highlightSpecialChars({ specialChars: SPECIAL_CHAR_REGEX }),
  selection,
  dropCursor(),
  EditorView.lineWrapping,
  EditorState.allowMultipleSelections.of(true),
  EditorState.tabSize.of(2),
  indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  bracketMatching(),
  closeBrackets(),
  rectangularSelection(),
  crosshairCursor(),
  highlightSelectionMatches(),
  keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap]),
];
