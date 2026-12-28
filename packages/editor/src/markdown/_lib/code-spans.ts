import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { codeFenceLanguage } from "../lib/markdown-fences";

export type CodeFence = { from: number; to: number; language: string; code: string; source: string };
type CodeSpans = { fences: readonly CodeFence[]; all: readonly { from: number; to: number }[] };

const known = new WeakMap<Tree, CodeSpans>();

/** The code of a note as far as it is parsed: its fences, and every span of code. Read once for each syntax tree. */
export const codeSpans = (state: EditorState): CodeSpans => {
  const tree = syntaxTree(state);
  const before = known.get(tree);
  if (before) return before;
  const fences: CodeFence[] = [];
  const all: { from: number; to: number }[] = [];
  tree.iterate({
    enter: ({ name, from, to }) => {
      if (name !== "FencedCode" && name !== "InlineCode" && name !== "CodeBlock") return;
      all.push({ from, to });
      if (name !== "FencedCode") return;
      const source = state.sliceDoc(from, to);
      const lines = source.split("\n");
      fences.push({ from, to, language: codeFenceLanguage(lines[0] ?? ""), code: lines.slice(1, -1).join("\n"), source });
    },
  });
  const spans = { fences, all };
  known.set(tree, spans);
  return spans;
};
