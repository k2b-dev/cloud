import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { listKindAt } from "@k2b/editor/markdown";
import type { SyntaxNode, Tree } from "@lezer/common";
import { inQuote, rowAt } from "../../../lib/editor/note-signs";

/** Same parse budget as the list commands; a range that cannot be parsed in time is left alone. */
const PARSE_BUDGET_MS = 50;
export const parsedTree = (state: EditorState, pos: number) => ensureSyntaxTree(state, state.doc.lineAt(pos).to, PARSE_BUDGET_MS);

export const headingNodeAt = (state: EditorState, tree: Tree) => {
  const line = state.doc.lineAt(state.selection.main.head);
  let heading: SyntaxNode | undefined;
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(node) {
      if (/^(?:ATXHeading[1-6]|SetextHeading[12])$/.test(node.name)) heading = node.node;
    },
  });
  return heading;
};
export const headingAt = (state: EditorState, tree: Tree) => Number(headingNodeAt(state, tree)?.name.at(-1) ?? 0);

/** Whether the caret stands in a block of code, its fences included. */
const inCodeBlock = (state: EditorState, tree: Tree) => {
  for (const side of [-1, 1] as const)
    for (let node: SyntaxNode | null = tree.resolveInner(state.selection.main.head, side); node; node = node.parent)
      if (node.name === "FencedCode" || node.name === "CodeBlock") return true;
  return false;
};

/** The lines a quote is set on or taken from: a selection that ends at the start of a line leaves that line out. */
export const quotedLines = (state: EditorState) => {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from);
  const last = state.doc.lineAt(to);
  const end = to > from && last.from === to ? last.number - 1 : last.number;
  return Array.from({ length: end - first.number + 1 }, (_, i) => state.doc.line(first.number + i));
};

export const LIST_KINDS = ["bullet", "ordered", "task"] as const;

/** What the selected lines are; `list` is the kind they all share. The server reads it too, for the bar it draws. */
export const lineStyle = (state: EditorState, tree: Tree) => {
  const list = listKindAt(state);
  return {
    quote: quotedLines(state).every((line) => inQuote(line, rowAt(state, line))),
    codeBlock: inCodeBlock(state, tree),
    list: LIST_KINDS.find((kind) => kind === list) ?? null,
    heading: headingAt(state, tree),
  };
};
export type LineStyle = ReturnType<typeof lineStyle>;
