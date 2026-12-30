/** Toolbar and keyboard commands. Each one is a plain Markdown edit of the selection. */
import { type ChangeSpec, EditorSelection, type EditorState, Facet, type Line, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { findTables } from "./markdown-table";

/** Insertion text follows the editor's inherited locale, including keyboard commands. */
export const formatLabels = Facet.define<
  { link: string; column: (column: number) => string },
  { link: string; column: (column: number) => string }
>({
  combine: (values) => values[0] ?? { link: "Link", column: (column) => `Column ${column}` },
});

/** The line breaks before a table inserted at the end of `line`: right under a list item, a quote or a box it would be text of it. */
export const tableLead = (state: EditorState, line: Line): string => {
  if (/[^ \t]/.test(line.text)) return "\n\n";
  const before = state.sliceDoc(0, line.to);
  return findTables(`${before}|a|\n|-|`).at(-1)?.from === line.to ? "" : "\n";
};

/** Named Markdown marks or an app's single-line paired delimiter (for example Notebook's `==`). */
export type InlineFormat = "bold" | "italic" | "code" | "strike" | "link" | { marker: string };
/** What stands on both sides of formatted text; a link has no such sign. */
export const formatMarker = (name: InlineFormat): string | undefined =>
  typeof name === "string" ? { bold: "**", italic: "*", code: "`", strike: "~~", link: undefined }[name] : name.marker;
/** Pure transaction spec, also used when a missing table cell must be materialized atomically. */
export const inlineFormat = (state: EditorState, name: InlineFormat): TransactionSpec => {
  if (name === "link") {
    const { from, to } = state.selection.main;
    const label = state.sliceDoc(from, to) || state.facet(formatLabels).link;
    return {
      changes: { from, to, insert: `[${label}](https://)` },
      selection: { anchor: from + label.length + 3, head: from + label.length + 11 },
      userEvent: "input.format",
    };
  }
  const marker = formatMarker(name);
  // A host inline delimiter must not split a cell or introduce another row.
  if (!marker || /[|\r\n]/.test(marker)) return {};
  return {
    ...state.changeByRange((range) => {
      const text = state.sliceDoc(range.from, range.to);
      const before = state.sliceDoc(Math.max(0, range.from - marker.length), range.from);
      const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + marker.length));
      const italicBoundary =
        name !== "italic" ||
        ((/\*+$/.exec(state.sliceDoc(state.doc.lineAt(range.from).from, range.from))?.[0].length ?? 0) % 2 === 1 &&
          (/^\*+/.exec(state.sliceDoc(range.to, state.doc.lineAt(range.to).to))?.[0].length ?? 0) % 2 === 1);
      if (before === marker && after === marker && italicBoundary)
        return {
          changes: [
            { from: range.from - marker.length, to: range.from },
            { from: range.to, to: range.to + marker.length },
          ],
          range: EditorSelection.range(range.from - marker.length, range.to - marker.length),
        };
      return {
        changes: { from: range.from, to: range.to, insert: `${marker}${text}${marker}` },
        range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
      };
    }),
    userEvent: "input.format",
  };
};

/** One edit of the selection. The focus stays in the text, or goes there from the toolbar. */
const command = (edit: (state: EditorState) => TransactionSpec) => (view: EditorView) => {
  if (view.state.readOnly) return false;
  view.dispatch({ userEvent: "input.format", ...edit(view.state) });
  view.focus();
  return true;
};
const inlineCommand = (name: InlineFormat) => command((state) => inlineFormat(state, name));

/** Changes the beginning of all selected lines; `edit` gets them from top to bottom. */
const lineCommand = (edit: (lines: Line[], state: EditorState) => ChangeSpec[]) =>
  command((state) => {
    const numbers = new Set<number>();
    for (const range of state.selection.ranges)
      for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) numbers.add(n);
    const lines = [...numbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
    const changes = state.changes(edit(lines, state));
    // A caret at the line start follows the new prefix, so the next typed letter lands after it.
    return { changes, selection: state.selection.map(changes, 1) };
  });

const linePrefix = (pattern: RegExp, prefix: string) =>
  lineCommand((lines) => {
    const all = lines.every((line) => pattern.test(line.text));
    return lines.map(({ from, text }) => (all ? { from, to: from + pattern.exec(text)![0].length } : { from, insert: prefix }));
  });

const orderedList = lineCommand((lines, state) => {
  const marker = /^(\s*)(\d+)\. /;
  const remove = lines.every((line) => marker.test(line.text));
  let ordinal = 1;
  let previous = -1;
  let indentation = "";
  return lines.map((line) => {
    const match = marker.exec(line.text);
    const indent = /^\s*/.exec(line.text)?.[0] ?? "";
    if (line.number !== previous + 1 || indent !== indentation) {
      const preceding = line.number > 1 ? marker.exec(state.doc.line(line.number - 1).text) : null;
      ordinal = match ? Number(match[2]) : preceding?.[1] === indent ? Number(preceding[2]) + 1 : 1;
    }
    previous = line.number;
    indentation = indent;
    return {
      from: line.from + indent.length,
      to: line.from + (match?.[0].length ?? indent.length),
      insert: remove ? "" : `${ordinal++}. `,
    };
  });
});

const heading = (level: number) => {
  const prefix = `${"#".repeat(level)} `;
  return lineCommand((lines) => {
    const remove = lines.every((line) => line.text.startsWith(prefix));
    return lines.map(({ from, text }) => ({
      from,
      to: from + (/^#{1,6} /.exec(text)?.[0].length ?? 0),
      insert: remove ? "" : prefix,
    }));
  });
};

const insertTable = command((state) => {
  const line = state.doc.lineAt(state.selection.main.from);
  const lead = tableLead(state, line);
  const labels = state.facet(formatLabels);
  const first = labels.column(1);
  const anchor = line.to + lead.length + 2;
  return {
    changes: { from: line.to, insert: `${lead}| ${first} | ${labels.column(2)} |\n| --- | --- |\n|   |   |\n` },
    selection: { anchor, head: anchor + first.length },
  };
});

export const commands = {
  bold: inlineCommand("bold"),
  italic: inlineCommand("italic"),
  code: inlineCommand("code"),
  strike: inlineCommand("strike"),
  heading: heading(2),
  heading1: heading(1),
  heading2: heading(2),
  heading3: heading(3),
  codeBlock: command((state) => {
    const from = state.doc.lineAt(state.selection.main.from).from;
    const to = state.doc.lineAt(state.selection.main.to).to;
    const text = state.sliceDoc(from, to);
    let fenceLength = 3;
    for (const match of text.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, match[0].length + 1);
    const fence = "`".repeat(fenceLength);
    const lead = from > 0 && state.doc.lineAt(from - 1).length ? "\n" : "";
    const tail = to < state.doc.length && state.doc.lineAt(to + 1).length ? "\n" : "";
    const start = from + lead.length + fence.length + 1;
    return {
      changes: { from, to, insert: `${lead}${fence}\n${text}\n${fence}${tail}` },
      selection: { anchor: start, head: start + text.length },
    };
  }),
  bulletList: linePrefix(/^\s*[-*] /, "- "),
  orderedList,
  quote: linePrefix(/^> ?/, "> "),
  link: inlineCommand("link"),
  table: (view: EditorView) => {
    const inserted = insertTable(view);
    if (inserted)
      queueMicrotask(() => {
        if (!view.dom.isConnected) return;
        const { from } = view.state.selection.main;
        const table = [...view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")].find(
          (element) => view.posAtDOM(element) === from - 2,
        );
        // The first title is chosen, so typing replaces it.
        table?.querySelector<HTMLElement>(".k2b-ste-field")?.focus();
      });
    return inserted;
  },
  rule: command((state) => {
    const line = state.doc.lineAt(state.selection.main.from);
    const previousHasText = line.number > 1 && state.doc.line(line.number - 1).text.trim().length > 0;
    const lead = line.length ? "\n\n" : previousHasText ? "\n" : "";
    return { changes: { from: line.to, insert: `${lead}---\n` } };
  }),
};
