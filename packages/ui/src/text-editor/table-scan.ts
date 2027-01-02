/** Reads the tables of a text. Only the editor uses this directly; `markdown-table.ts` holds what others may use. */
import { parser } from "@lezer/markdown";
import { gfm } from "./gfm";
import type { Align, Cell, Line, Table } from "./table-lines";

/**
 * Reads only the blocks of a text. What stands inside a line never decides where a table is, and it would take most of the
 * time: with thousands of brackets in one paragraph, minutes.
 */
const blocks = parser.configure([
  gfm,
  // In the place of the first rule for what stands inside a line, so that no other rule is asked.
  { parseInline: [{ name: "Escape", parse: (line) => line.end }] },
]);

export const parseLine = (text: string, from: number, lineBreak: string): Line => {
  const pipes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "|") pipes.push(from + i);
  }
  const leadingPipe = pipes[0] === from + text.search(/[^ \t]/);
  const trailingPipe = pipes.length > (leadingPipe ? 1 : 0) && pipes.at(-1) === from + text.trimEnd().length - 1;
  const cells: Cell[] = [];
  let start = leadingPipe ? pipes[0]! + 1 : from;
  const addCell = (end: number) => {
    const segment = text.slice(start - from, end - from);
    const trimmed = segment.trim();
    const at = start + (trimmed ? segment.length - segment.trimStart().length : Math.min(1, segment.length));
    cells.push({ from: at, to: at + trimmed.length, text: trimmed });
  };
  for (const pipe of leadingPipe ? pipes.slice(1) : pipes) {
    addCell(pipe);
    start = pipe + 1;
  }
  if (!trailingPipe) addCell(from + text.length);
  return { from, to: from + text.length, pipes, leadingPipe, trailingPipe, cells, lineBreak };
};

const alignOf = (text: string): Align =>
  text.startsWith(":") ? (text.endsWith(":") ? "center" : "left") : text.endsWith(":") ? "right" : null;

export type TableScan = {
  tables: Table[];
  /** What was read, with `\n` as its only line break, and its parse; without a pipe there is no table to look for. */
  text: string;
  tree?: ReturnType<typeof blocks.parse>;
};

/** Only top-level tables count, never code, quotations or lists. */
export const scanTables = (doc: string): TableScan => {
  const tables: Table[] = [];
  // Avoid parsing ordinary prose.
  if (!doc.includes("|")) return { tables, text: doc };
  const lines: { text: string; from: number; normalizedFrom: number; lineBreak: string }[] = [];
  let from = 0,
    normalizedFrom = 0;
  for (const match of doc.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    if (match[0] === "" && from === doc.length) break;
    const text = match[1]!,
      lineBreak = match[2]!;
    lines.push({ text, from, normalizedFrom, lineBreak });
    from += match[0].length;
    normalizedFrom += text.length + (lineBreak ? 1 : 0);
  }
  // The tables come in the order of the text, so the search goes on where it stopped. A new search for each would take
  // seconds with many tables.
  let at = 0;
  const lineAt = (pos: number) => {
    while (at + 1 < lines.length && lines[at + 1]!.normalizedFrom <= pos) at++;
    return at;
  };
  const text = doc.replace(/\r\n?/g, "\n");
  const tree = blocks.parse(text);
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Table") continue;
    const rows = lines.slice(lineAt(node.from), lineAt(node.to) + 1).map((line) => parseLine(line.text, line.from, line.lineBreak));
    const header = rows[0]!,
      separator = rows[1];
    if (!separator) continue;
    tables.push({
      from: header.from,
      to: rows.at(-1)!.to,
      lines: rows,
      align: separator.cells.map((cell) => alignOf(cell.text)),
      columns: header.cells.length,
    });
  }
  return { tables, text, tree };
};

/**
 * Problems that must stay visible before formatted output is sent. A damaged separator makes GFM read a table as a
 * paragraph: two adjacent pipe-framed rows there still need review.
 */
export const tableIssues = ({ tables, text, tree }: TableScan): { extraCells: boolean; missingSeparator: boolean } => {
  let missingSeparator = false;
  for (let node = tree?.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name !== "Paragraph") continue;
    let consecutive = 0;
    for (const row of text.slice(node.from, node.to).split("\n")) {
      const line = parseLine(row, 0, "");
      consecutive = line.leadingPipe && line.trailingPipe ? consecutive + 1 : 0;
      if (consecutive > 1) missingSeparator = true;
    }
  }
  return { extraCells: tables.some((table) => table.lines.some((line) => line.cells.length > table.columns)), missingSeparator };
};
