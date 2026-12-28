/**
 * Pure GFM table edits in original Markdown coordinates. Markdown is the only
 * model; callers reparse after applying a transaction. No repair of damaged
 * tables or prose is attempted. Extra and missing body cells remain inspectable.
 */
import type { ChangeDesc } from "@codemirror/state";
import { GFM, parser } from "@lezer/markdown";

export type Align = "left" | "center" | "right" | null;
export type Change = { from: number; to: number; insert: string };
/** Trimmed raw content, with absolute UTF-16 source offsets. */
export type Cell = { from: number; to: number; text: string };
export type Line = {
  from: number;
  to: number;
  pipes: number[];
  leadingPipe: boolean;
  trailingPipe: boolean;
  cells: Cell[];
  /** Original terminator, used when inserting rows. */
  lineBreak?: string;
};
export type Table = {
  from: number;
  to: number;
  /** Header, delimiter, then body rows. */
  lines: Line[];
  align: Align[];
  columns: number;
};

const gfm = parser.configure(GFM);
const index = (value: number) => Number.isSafeInteger(value) && value >= 0;
const normalizeBreaks = (value: string) => value.replace(/\r\n|[\r\n\u2028\u2029]/g, " ");
const splitsCharacter = (value: string, at: number): boolean => {
  const before = value.charCodeAt(at - 1),
    after = value.charCodeAt(at);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
};

const parseLine = (text: string, from: number, lineBreak: string): Line => {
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

/** Only top-level Lezer GFM tables: never code, block quotes, or list items. */
export const findTables = (doc: string): Table[] => {
  // GFM requires a pipe. Avoid another whole-document parse on every edit to ordinary prose.
  if (!doc.includes("|")) return [];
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
  if (!lines.length) return [];
  const lineAt = (pos: number) => {
    let low = 0,
      high = lines.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (lines[mid]!.normalizedFrom <= pos) low = mid;
      else high = mid;
    }
    return low;
  };
  const tree = gfm.parse(lines.map((line) => line.text + (line.lineBreak ? "\n" : "")).join(""));
  const tables: Table[] = [];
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
  return tables;
};

export const tableAt = (doc: string, pos: number): Table | null =>
  findTables(doc).find((table) => pos >= table.from && pos <= table.to) ?? null;

const DELIMITER = /^[ \t]*\|?([ \t]*:?-+:?[ \t]*\|)+([ \t]*:?-+:?[ \t]*)?$/;
/**
 * Whether the lines alone leave open that a table needs review: only then the note is worth a parse. It errs on the side
 * of asking the parser.
 */
const mayNeedReview = (lines: readonly string[]): boolean => {
  let before: Line | null = null;
  /** How many columns the header above has, and how many lines framed by pipes stand one after the other. */
  let columns: number | null = null;
  let framed = 0;
  let sound = false;
  let begins = true;
  for (const text of lines) {
    if (!text.trim()) {
      before = columns = null;
      framed = 0;
      sound = false;
      begins = true;
      continue;
    }
    const line = parseLine(text, 0, "");
    if (columns !== null && line.cells.length > columns) return true;
    const delimits = before !== null && DELIMITER.test(text);
    if (before && delimits) columns = Math.min(columns ?? before.cells.length, before.cells.length);
    if (line.leadingPipe && line.trailingPipe) {
      framed++;
      // The second line of a block is the delimiter of a whole table, or its parser has to say what this is.
      if (framed === 2) sound = begins && delimits && line.cells.length === before?.cells.length;
      if (framed >= 2 && !sound) return true;
    } else {
      framed = 0;
      sound = false;
    }
    begins = before === null;
    before = line;
  }
  return false;
};

/**
 * Problems that must stay visible before formatted output is sent. A damaged
 * separator makes GFM fall back to a paragraph: two adjacent pipe-framed rows
 * there still need review. This only inspects top-level paragraph nodes, never
 * code, quotations or lists, and does not repair or rewrite any text.
 */
export const inspectTableStructure = (doc: string): { extraCells: boolean; missingSeparator: boolean } => {
  // Both GFM tables and the damaged pipe-framed rows below require a pipe.
  // Avoid parsing large prose twice on every editor update and mail preview.
  const normalized = doc.replace(/\r\n?/g, "\n");
  if (!doc.includes("|") || !mayNeedReview(normalized.split("\n"))) return { extraCells: false, missingSeparator: false };
  const extraCells = findTables(doc).some((table) => table.lines.some((line) => line.cells.length > table.columns));
  const tree = gfm.parse(normalized);
  let missingSeparator = false;
  for (let node = tree.topNode.firstChild; node && !missingSeparator; node = node.nextSibling) {
    if (node.name !== "Paragraph") continue;
    let consecutive = 0;
    for (const text of normalized.slice(node.from, node.to).split("\n")) {
      const line = parseLine(text, 0, "");
      consecutive = line.leadingPipe && line.trailingPipe ? consecutive + 1 : 0;
      if (consecutive >= 2) {
        missingSeparator = true;
        break;
      }
    }
  }
  return { extraCells, missingSeparator };
};
export const gridLine = (table: Table, row: number): Line | undefined => (index(row) ? table.lines[row === 0 ? 0 : row + 1] : undefined);
export const rowCount = (table: Table): number => table.lines.length - 1;

/** Literal displayed text → safe raw content. Call once, never on existing raw Markdown. */
export const escapeCell = (value: string): string => normalizeBreaks(value).replace(/[\\|]/g, "\\$&");

/** Display text and a raw offset for every displayed UTF-16 boundary. */
export const cellDisplayMap = (raw: string): { text: string; offsets: number[] } => {
  let text = "";
  const offsets = [0];
  for (let i = 0; i < raw.length; ) {
    const escaped = raw[i] === "\\" && (raw[i + 1] === "\\" || raw[i + 1] === "|");
    text += raw[i + (escaped ? 1 : 0)]!;
    i += escaped ? 2 : 1;
    offsets.push(i);
  }
  return { text, offsets };
};
/** Decode only table pipes and backslashes; leave inline Markdown source editable. */
export const displayCell = (raw: string): string => cellDisplayMap(raw).text;

/**
 * One minimal contiguous source edit from literal displayed input. Unchanged
 * escapes keep their exact bytes, including noncanonical lone backslashes.
 * `from` is the old cell's absolute start; input must NOT be pre-escaped.
 */
export const cellChanges = (raw: string, nextDisplayed: string, from: number): Change[] => {
  const { text, offsets } = cellDisplayMap(raw);
  const next = normalizeBreaks(nextDisplayed);
  if (text === next) return [];
  let prefix = 0,
    suffix = 0;
  while (prefix < text.length && prefix < next.length && text[prefix] === next[prefix]) prefix++;
  if (splitsCharacter(text, prefix) || splitsCharacter(next, prefix)) prefix--;
  while (
    suffix < text.length - prefix &&
    suffix < next.length - prefix &&
    text[text.length - suffix - 1] === next[next.length - suffix - 1]
  )
    suffix++;
  if (splitsCharacter(text, text.length - suffix) || splitsCharacter(next, next.length - suffix)) suffix--;
  const end = offsets[text.length - suffix]!;
  let start = offsets[prefix]!;
  let insert = escapeCell(next.slice(prefix, next.length - suffix));
  // A lone slash can consume the inserted pipe escape without changing the
  // displayed text, yet expose a structural pipe. Check source parity too.
  const candidate = raw.slice(0, start) + insert + raw.slice(end);
  let exposedPipe = false,
    escaped = false;
  for (const ch of candidate) {
    if (ch === "|" && !escaped) exposedPipe = true;
    escaped = ch === "\\" && !escaped;
  }
  // Newly exposing a final lone slash could escape an adjacent closing pipe.
  // Existing trailing escapes in an untouched suffix retain their bytes.
  if ((displayCell(candidate) !== next || exposedPipe || (escaped && suffix === 0)) && prefix > 0) {
    prefix--;
    start = offsets[prefix]!;
    insert = escapeCell(next.slice(prefix, next.length - suffix));
  }
  let to = end;
  while (start < to && insert && raw[start] === insert[0] && !splitsCharacter(raw, start + 1) && !splitsCharacter(insert, 1)) {
    start++;
    insert = insert.slice(1);
  }
  while (
    start < to &&
    insert &&
    raw[to - 1] === insert.at(-1) &&
    !splitsCharacter(raw, to - 1) &&
    !splitsCharacter(insert, insert.length - 1)
  ) {
    to--;
    insert = insert.slice(0, -1);
  }
  return [{ from: from + start, to: from + to, insert }];
};

/**
 * Map an edit based on an old cell through intervening document changes.
 * Deletes only surviving old-source spans (iterGaps), preserving remote inserts
 * and excluding replaced/deleted identities. Returns current-document offsets.
 * The caller must first verify that the mapped range is still the same cell;
 * concurrent structural/escape edits require resyncing its displayed snapshot.
 */
export const mappedCellChanges = (raw: string, nextDisplayed: string, from: number, changes: ChangeDesc): Change[] => {
  const edit = cellChanges(raw, nextDisplayed, from)[0];
  if (!edit) return [];
  const result: Change[] = [];
  changes.iterGaps((oldFrom, newFrom, length) => {
    const a = Math.max(edit.from, oldFrom),
      b = Math.min(edit.to, oldFrom + length);
    if (a < b) result.push({ from: newFrom + a - oldFrom, to: newFrom + b - oldFrom, insert: "" });
  });
  if (edit.insert) {
    const at = changes.mapPos(edit.from, 1);
    const deletion = result.find((change) => change.from === at);
    if (deletion) deletion.insert = edit.insert;
    else result.push({ from: at, to: at, insert: edit.insert });
  }
  return result.sort((a, b) => a.from - b.from || a.to - b.to);
};

const appendCells = (line: Line, count: number, separator = false): Change[] =>
  count > 0
    ? [
        {
          from: line.to,
          to: line.to,
          insert: (line.trailingPipe ? "" : " |") + (separator ? " --- |" : "   |").repeat(count),
        },
      ]
    : [];

/** Spike-compatible escaped RAW input; fills ragged cells within the existing grid width. */
export const setCellText = (table: Table, row: number, col: number, next: string): Change[] => {
  const line = gridLine(table, row);
  if (!line || !index(col) || col >= width(table)) return [];
  const cell = line.cells[col];
  if (cell) return cellChanges(cell.text, displayCell(next), cell.from);
  return [
    {
      from: line.to,
      to: line.to,
      insert: (line.trailingPipe ? "" : " |") + "   |".repeat(col - line.cells.length) + ` ${escapeCell(displayCell(next))} |`,
    },
  ];
};

export const insertRow = (table: Table, after: number): Change[] => {
  const line = after === 0 ? table.lines[1] : gridLine(table, after);
  if (!line) return [];
  const newline = table.lines[0]?.lineBreak || "\n";
  return [{ from: line.to, to: line.to, insert: `${newline}|${"   |".repeat(table.columns)}` }];
};
export const deleteRow = (table: Table, row: number): Change[] => {
  const line = gridLine(table, row),
    previous = table.lines[row];
  return row > 0 && line && previous ? [{ from: previous.to, to: line.to, insert: "" }] : [];
};
/** Move a body row, retaining every untouched row's original source and identities. */
export const moveRow = (source: string, table: Table, row: number, to: number): Change[] => {
  if (!index(row) || !index(to) || row === 0 || to === 0 || row === to) return [];
  const line = gridLine(table, row),
    target = gridLine(table, to),
    previous = table.lines[row];
  if (!line || !target || !previous) return [];
  const insertAt = row < to ? target.to : table.lines[to]!.to;
  return [
    { from: previous.to, to: line.to, insert: "" },
    { from: insertAt, to: insertAt, insert: source.slice(previous.to, line.to) },
  ].sort((a, b) => a.from - b.from);
};

/** Swap adjacent columns, including their alignment, without rewriting other cells. */
export const moveColumn = (table: Table, column: number, to: number): Change[] => {
  if (!index(column) || !index(to) || Math.abs(column - to) !== 1 || column >= table.columns || to >= table.columns) return [];
  // Complete ragged rows first, so a move cannot discard or invent a target.
  if (table.lines.some((line) => line.cells.length !== table.columns)) return [];
  return table.lines
    .flatMap((line) => {
      const a = line.cells[column]!,
        b = line.cells[to]!;
      return a.text === b.text
        ? []
        : [
            { from: a.from, to: a.to, insert: b.text },
            { from: b.from, to: b.to, insert: a.text },
          ];
    })
    .sort((a, b) => a.from - b.from);
};

/** A hidden header is an empty GFM header; its former values become the first body row. */
export const toggleHeader = (source: string, table: Table): Change[] => {
  const header = table.lines[0]!,
    separator = table.lines[1]!;
  const newline = header.lineBreak || "\n";
  const marker = source.slice(separator.from, separator.to);
  if (header.cells.some((cell) => cell.text))
    return [
      { from: table.from, to: table.from, insert: `|${"   |".repeat(table.columns)}${newline}${marker}${newline}` },
      { from: header.to, to: separator.to, insert: "" },
    ];
  const first = table.lines[2];
  if (!first || !first.cells.some((cell) => cell.text) || first.cells.length > table.columns) return [];
  const padding = appendCells(first, table.columns - first.cells.length)[0]?.insert ?? "";
  return [
    { from: table.from, to: first.from, insert: "" },
    { from: first.to, to: first.to, insert: `${padding}${newline}${marker}` },
  ];
};

/** Delete only the selected table; surrounding prose remains byte-for-byte intact. */
export const deleteTable = (table: Table): Change[] => [{ from: table.from, to: table.to, insert: "" }];

/** Columns of the widest line, extra cells included. */
export const width = (table: Table) => table.lines.reduce((max, line) => Math.max(max, line.cells.length), table.columns);

/** Insert before `at`, including at the widest row's end; pad ragged rows without dropping cells. */
export const insertColumn = (table: Table, at: number): Change[] => {
  if (!index(at) || at > width(table)) return [];
  return table.lines.flatMap((line, i) => {
    if (at >= line.cells.length) return appendCells(line, at - line.cells.length + 1, i === 1);
    const pos = line.leadingPipe ? line.pipes[at]! + 1 : at === 0 ? line.from : line.pipes[at - 1]! + 1;
    return [{ from: pos, to: pos, insert: (at === 0 && !line.leadingPipe ? "|" : "") + (i === 1 ? " --- |" : "   |") }];
  });
};
/** Complete a ragged grid without changing or removing any existing cell. */
export const completeColumns = (table: Table): Change[] => {
  const columns = width(table);
  return table.lines.flatMap((line, i) => appendCells(line, columns - line.cells.length, i === 1));
};

export const deleteColumn = (table: Table, col: number): Change[] => {
  if (!index(col) || col >= width(table) || (table.columns <= 1 && col < table.columns)) return [];
  return table.lines.flatMap((line, row) => {
    if (col >= line.cells.length) return [];
    const before = line.leadingPipe ? line.pipes[col]! : col === 0 ? line.from - 1 : line.pipes[col - 1]!;
    const after = line.leadingPipe ? line.pipes[col + 1] : line.pipes[col];
    // A blank physical line would end the table and orphan later body rows.
    // Preserve a delimiter as the explicit empty row, or insert one if absent.
    if (line.cells.length === 1 && !line.leadingPipe) {
      return [{ from: line.from, to: after ?? line.to, insert: after === undefined ? "|" : "" }];
    }
    // Keep the last delimiter when reducing to one cell. Lezer additionally
    // needs a trailing delimiter on a one-cell separator (a leading one alone
    // is not recognized), so add it only on that marker line when necessary.
    if (line.cells.length === 2 && !line.trailingPipe) {
      if (col === 1) return [{ from: before + 1, to: line.to, insert: "" }];
      if (!line.leadingPipe)
        return [{ from: line.from, to: after!, insert: "" }, ...(row === 1 ? [{ from: line.to, to: line.to, insert: "|" }] : [])];
      return [{ from: before + 1, to: after! + 1, insert: "" }, ...(row === 1 ? [{ from: line.to, to: line.to, insert: "|" }] : [])];
    }
    // With omitted outer pipes, remove the preceding delimiter for the last cell.
    if (after === undefined && col > 0) return [{ from: before, to: line.to, insert: "" }];
    if (after === undefined) return [{ from: before + 1, to: line.to, insert: "" }];
    return [{ from: before + 1, to: after + 1, insert: "" }];
  });
};

export type MenuAction =
  | "completeColumns"
  | "rowAbove"
  | "rowBelow"
  | "colLeft"
  | "colRight"
  | "deleteRow"
  | "deleteCol"
  | "moveRowUp"
  | "moveRowDown"
  | "moveColLeft"
  | "moveColRight"
  | "toggleHeader"
  | "deleteTable"
  | "alignLeft"
  | "alignCenter"
  | "alignRight";

/** How rows or columns change their place. Rows count from the header, which is 0. */
export type TableStep =
  | { kind: "insert"; axis: "row" | "column"; at: number }
  | { kind: "remove"; axis: "row" | "column"; at: number }
  | { kind: "move"; axis: "row" | "column"; from: number; to: number }
  /** The new row of each row, the header included. */
  | { kind: "sort"; places: readonly number[] };

/**
 * Edits formulas after one person changed the title of a column, in a table that has the new title. `title` is what it
 * was before their first change, `start` the table at that moment, and `shown` every title it has had since.
 */
export type RenameFormulas = (table: Table, column: number, edit: { title: string; start: Table; shown: ReadonlySet<string> }) => Change[];
/**
 * Edits formulas so that they keep naming the same cells through a step; in the coordinates before it. `loses` marks an
 * address whose line goes away, or a range that loses the line at one of its ends: the new text does not tell the old one.
 */
export type FormulaChange = Change & { loses?: true };
export type MoveFormulas = (table: Table, step: TableStep) => FormulaChange[];

/** The step of a menu action; null when every cell keeps its place. */
export const stepOf = (table: Table, action: MenuAction, row: number, column: number): TableStep | null => {
  switch (action) {
    case "rowAbove":
      return { kind: "insert", axis: "row", at: Math.max(1, row) };
    case "rowBelow":
      return { kind: "insert", axis: "row", at: row + 1 };
    case "deleteRow":
      return { kind: "remove", axis: "row", at: row };
    case "moveRowUp":
      return { kind: "move", axis: "row", from: row, to: row - 1 };
    case "moveRowDown":
      return { kind: "move", axis: "row", from: row, to: row + 1 };
    case "colLeft":
      return { kind: "insert", axis: "column", at: column };
    case "colRight":
      return { kind: "insert", axis: "column", at: column + 1 };
    case "deleteCol":
      return { kind: "remove", axis: "column", at: column };
    case "moveColLeft":
      return { kind: "move", axis: "column", from: column, to: column - 1 };
    case "moveColRight":
      return { kind: "move", axis: "column", from: column, to: column + 1 };
    // A hidden header is an empty row above the former one.
    case "toggleHeader":
      return { kind: table.lines[0]!.cells.some((cell) => cell.text) ? "insert" : "remove", axis: "row", at: 0 };
    default:
      return null;
  }
};

/**
 * Edits inside cells together with a change of rows or columns, both in the coordinates of the source. The structure is
 * planned on the edited cells, because moving a row or a column writes its text again; `cells` keeps the other edits.
 */
export const planWithCells = <Edit extends Change, CellEdit extends Change>(
  source: string,
  table: Table,
  edits: readonly CellEdit[],
  plan: (source: string, table: Table) => Edit[],
): { cells: CellEdit[]; structure: Edit[] } => {
  if (!edits.length) return { cells: [], structure: plan(source, table) };
  const sorted = [...edits].sort((a, b) => a.from - b.from);
  const edited = applyChanges(source, sorted);
  const target = findTables(edited).find((candidate) => candidate.from === table.from);
  if (!target) return { cells: [], structure: plan(source, table) };
  // The ends of a structural edit are ends of cells, so they never lie inside an edited part.
  const inSource = (at: number): number => {
    let shift = 0;
    for (const edit of sorted) {
      if (edit.from + shift + edit.insert.length > at) break;
      shift += edit.insert.length - (edit.to - edit.from);
    }
    return at - shift;
  };
  const structure = plan(edited, target).map((edit) => ({ ...edit, from: inSource(edit.from), to: inSource(edit.to) }));
  const cells = structure.length ? sorted.filter((cell) => !structure.some((edit) => cell.from >= edit.from && cell.to <= edit.to)) : [];
  return { cells, structure };
};

export const setAlign = (table: Table, col: number, align: Align): Change[] => {
  if (!index(col)) return [];
  const cell = table.lines[1]?.cells[col];
  if (!cell) return [];
  const result: Change[] = [];
  const left = align === "left" || align === "center",
    right = align === "right" || align === "center";
  const hasLeft = cell.text.startsWith(":"),
    hasRight = cell.text.endsWith(":");
  if (left !== hasLeft) result.push({ from: cell.from, to: cell.from + Number(hasLeft), insert: left ? ":" : "" });
  if (right !== hasRight) result.push({ from: cell.to - Number(hasRight), to: cell.to, insert: right ? ":" : "" });
  return result;
};

/** First grid row is the header; pad short rows, preserve every extra cell. */
export const tableFromGrid = (grid: string[][]): string => {
  const columns = grid.reduce((max, row) => Math.max(max, row.length), 1);
  const rows = (grid.length ? grid : [[]]).map(
    (row) => `| ${Array.from({ length: columns }, (_, col) => escapeCell(row[col] ?? "")).join(" | ")} |`,
  );
  rows.splice(1, 0, `|${" --- |".repeat(columns)}`);
  return rows.join("\n");
};

/** Quoted TSV (including doubled quotes and embedded newlines). Invalid quotes stay raw. */
export const parseTsv = (text: string): string[][] | null => {
  if (!text.includes("\t")) return null;
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false,
    closed = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closed = true;
      } else cell += ch;
    } else if (ch === '"' && cell === "" && !closed) quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
      closed = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      closed = false;
    } else if (closed) return null;
    else cell += ch;
  }
  if (quoted) return null;
  if (cell !== "" || row.length || closed) {
    row.push(cell);
    rows.push(row);
  }
  return rows.length ? rows : null;
};

/** Apply sorted or unsorted, non-overlapping edits in old-document coordinates. */
export const applyChanges = (doc: string, changes: Change[]): string => {
  const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let result = "",
    pos = 0;
  for (const change of sorted) {
    if (!index(change.from) || !index(change.to) || change.from < pos || change.to < change.from || change.to > doc.length)
      throw new RangeError("Invalid or overlapping table changes");
    result += doc.slice(pos, change.from) + change.insert;
    pos = change.to;
  }
  return result + doc.slice(pos);
};

/**
 * Settle recognized ragged GFM tables without deleting or rewriting source.
 * Extra cells become named-grid positions with empty headers, never discarded.
 * Unrecognizable tables remain raw text for the application's check state;
 * code, quotes and lists are not repair candidates.
 */
export const repairTables = (doc: string, maxLength: number): Change[] => {
  if (!Number.isSafeInteger(maxLength) || maxLength < 0) throw new RangeError("Invalid repair text budget");
  const candidates = findTables(doc)
    .map((table) => ({ table, columns: width(table) }))
    .filter(({ table, columns }) => table.lines.some((line) => line.cells.length !== columns));
  let length = doc.length;
  // A wide row followed by many short rows can require quadratic padding.
  // Count first; leave the damage visible if the document budget cannot fit it.
  for (const { table, columns } of candidates) {
    for (const [row, line] of table.lines.entries()) {
      const count = columns - line.cells.length;
      length += count * (row === 1 ? 6 : 4) + (line.trailingPipe ? 0 : 2);
      if (length > maxLength) return [];
    }
  }
  return candidates.flatMap(({ table, columns }) =>
    table.lines.flatMap((line, row) => {
      const padding = appendCells(line, columns - line.cells.length, row === 1);
      if (padding.length) return padding;
      // Surviving peer text after append undo becomes an explicit extra cell.
      return line.trailingPipe ? [] : [{ from: line.to, to: line.to, insert: " |" }];
    }),
  );
};
