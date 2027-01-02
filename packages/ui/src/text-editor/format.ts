/**
 * What the toolbar and keyboard commands write. Each one is a plain Markdown edit of the selection. It loads after the first
 * part of the editor, so it takes everything it shares with that part as `tools`.
 */
import type { ChangeSpec, EditorSelection, EditorState, Line, TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Waiting } from "./clipboard-loading";
import type { InlineFormat } from "./format-labels";
import type { TableTools } from "./table";

type FormatTools = Pick<TableTools, "EditorSelection" | "formatLabels">;
/** What stands on both sides of formatted text; a link has no such sign. */
export const formatMarker = (name: InlineFormat): string | undefined =>
  typeof name === "string" ? { bold: "**", italic: "*", code: "`", strike: "~~", link: undefined }[name] : name.marker;
/** Pure transaction spec, also used when a missing table cell must be materialized atomically. */
export const inlineFormat = (state: EditorState, { EditorSelection, formatLabels }: FormatTools, name: InlineFormat): TransactionSpec => {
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
        // Two signs and not a new word, so a caret in the word stays in it.
        changes: [
          { from: range.from, insert: marker },
          { from: range.to, insert: marker },
        ],
        range: EditorSelection.range(range.from + marker.length, range.to + marker.length),
      };
    }),
    userEvent: "input.format",
  };
};

type Edit = (state: EditorState, tools: FormatTools) => TransactionSpec;
const inlineCommand =
  (name: InlineFormat): Edit =>
  (state, tools) =>
    inlineFormat(state, tools, name);

/** Changes the beginning of all selected lines; `edit` gets them from top to bottom. */
const lineCommand =
  (edit: (lines: Line[], state: EditorState) => ChangeSpec[]): Edit =>
  (state) => {
    const numbers = new Set<number>();
    for (const range of state.selection.ranges)
      for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) numbers.add(n);
    const lines = [...numbers].sort((a, b) => a - b).map((n) => state.doc.line(n));
    const changes = state.changes(edit(lines, state));
    // A caret at the line start follows the new prefix, so the next typed letter lands after it.
    return { changes, selection: state.selection.map(changes, 1) };
  };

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

const insertTable: Edit = (state, { formatLabels }) => {
  const line = state.doc.lineAt(state.selection.main.from);
  const lead = line.length ? "\n\n" : "";
  const labels = state.facet(formatLabels);
  const first = labels.column(1);
  const anchor = line.to + lead.length + 2;
  return {
    changes: { from: line.to, insert: `${lead}| ${first} | ${labels.column(2)} |\n| --- | --- |\n|   |   |\n` },
    selection: { anchor, head: anchor + first.length },
  };
};

const edits = {
  bold: inlineCommand("bold"),
  italic: inlineCommand("italic"),
  code: inlineCommand("code"),
  strike: inlineCommand("strike"),
  heading: heading(2),
  heading1: heading(1),
  heading2: heading(2),
  heading3: heading(3),
  codeBlock: (state) => {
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
  },
  bulletList: linePrefix(/^\s*[-*] /, "- "),
  orderedList,
  quote: linePrefix(/^> ?/, "> "),
  link: inlineCommand("link"),
  table: insertTable,
  rule: (state) => {
    const line = state.doc.lineAt(state.selection.main.from);
    const previousHasText = line.number > 1 && state.doc.line(line.number - 1).text.trim().length > 0;
    const lead = line.length ? "\n\n" : previousHasText ? "\n" : "";
    return { changes: { from: line.to, insert: `${lead}---\n` } };
  },
} satisfies Record<string, Edit>;
export type CommandName = keyof typeof edits;

/** The first title of a new table is chosen, so typing replaces it. */
const enterNewTable = (view: EditorView) =>
  queueMicrotask(() => {
    if (!view.dom.isConnected) return;
    const { from } = view.state.selection.main;
    const table = [...view.contentDOM.querySelectorAll<HTMLElement>(".k2b-ste-table")].find(
      (element) => view.posAtDOM(element) === from - 2,
    );
    table?.querySelector<HTMLElement>(".k2b-ste-field")?.focus();
  });

/** The place of a command that waited. It moves along with every change, and takes in what the person typed there. */
const placeOf = ({ selection, since }: Waiting, tools: TableTools) =>
  since.reduce((place: EditorSelection, { changes, docChanged, transactions }) => {
    if (!docChanged) return place;
    if (!transactions.some((tr) => ["input", "delete", "move", "undo", "redo"].some((event) => tr.isUserEvent(event))))
      return place.map(changes, 1);
    const ranges = place.ranges.map(({ from, to }) => tools.EditorSelection.range(changes.mapPos(from, -1), changes.mapPos(to, 1)));
    return tools.EditorSelection.create(ranges, place.mainIndex);
  }, selection);

/** One edit of the selection. The focus stays in the text, or goes there from the toolbar. `own` waited, as one of `all`. */
export const runCommand = (view: EditorView, tools: TableTools, name: CommandName, own?: Waiting, all: Iterable<Waiting> = []): boolean => {
  const { state } = view;
  const edit: Edit = edits[name];
  if (!own) {
    view.dispatch({ userEvent: "input.format", ...edit(state, tools) });
    view.focus();
    if (name === "table") enterNewTable(view);
    return true;
  }
  const selection = placeOf(own, tools);
  const stays = state.selection.eq(selection);
  const empty = selection.ranges.every((range) => range.empty);
  // Somebody took the text away, or the person went on before they typed anything between the two signs.
  if (state.readOnly || (empty && (!own.selection.main.empty || (!stays && ["bold", "italic", "code", "strike"].includes(name))))) {
    state.facet(tools.tableHost)?.onError("notApplied", name);
    return false;
  }
  const base = stays ? state : state.update({ selection, filter: false }).state;
  const { changes, newSelection } = base.update({ ...edit(base, tools), filter: false });
  // Several commands for the same text: the next one goes on with the selection that this one leaves. A paste looks for
  // its own place.
  const next = stays ? [...all].filter((other) => !("clipboard" in other) && placeOf(other, tools).eq(selection)) : [];
  view.dispatch({
    changes,
    // Who has gone on stays where they are, also between the two signs.
    selection: stays ? newSelection : state.selection.map(changes, -1),
    userEvent: "input.format",
    annotations: tools.isolateHistory.of("full"),
  });
  for (const other of next) Object.assign(other, { selection: view.state.selection, since: [] });
  // Another field keeps its caret.
  if (!view.dom.ownerDocument.activeElement?.matches("input, textarea, select, [contenteditable]")) view.focus();
  if (name === "table" && stays) enterNewTable(view);
  return true;
};
