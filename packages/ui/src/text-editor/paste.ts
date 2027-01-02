import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { deferredParts } from "./clipboard";
import { findTables } from "./markdown-table";
import { tableHost } from "./table";

/** What `paste-text.ts` uses of the first part of the editor. */
const tools = { ensureSyntaxTree, findTables, syntaxTree, tableHost };
export type PasteTools = typeof tools;

/** Cleans what a person pastes into the text. `clipboardLoading` keeps an earlier paste that needs it. */
export const cleanPaste = (onDroppedImages?: (count: number, files: File[]) => void, plain = false) =>
  EditorView.domEventHandlers({
    paste: (event, view) => deferredParts()?.pasteText(event, view, tools, onDroppedImages, plain) ?? false,
  });
