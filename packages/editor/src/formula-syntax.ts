/**
 * The one reader of table formulas: its words, its grammar, and its cell addresses. The evaluator in `formula.ts`, the
 * function that moves addresses in `formula-references.ts`, and the colors, suggestions and clicks of an open formula in
 * `formula-writing.ts` all start here, so they always mean the same cell.
 *
 * An address counts like a spreadsheet: the header is row 1, the first row below it is row 2, and `E:E` is every row
 * below the header. The title of a column wins over a letter or an address that is spelled the same.
 */

/** Longer formulas are refused: nobody types them, and a stranger could make every reader wait. */
export const MAX_FORMULA_LENGTH = 8_192;
/** How deep parentheses, calls and signs may stand inside each other. */
export const MAX_FORMULA_DEPTH = 64;
/** What a formula shows in place of an address whose cell is gone. */
export const GONE = "#REF!";

export type SyntaxError = { kind: "error"; code: "PARSE_ERROR" | "TOO_LONG" | "TOO_DEEP"; message: string };
const fail = (message: string, code: SyntaxError["code"] = "PARSE_ERROR"): SyntaxError => ({ kind: "error", code, message });

/** A place in the grid: columns and rows count from 0, and row 0 is the header. Without a row it is a whole column. */
export type Address = {
  column: number;
  row?: number;
  /** The `$` marks a person wrote; they have no effect here and stay when the address moves. */
  fixedColumn?: boolean;
  fixedRow?: boolean;
};

const ADDRESS = /^(\$?)([a-z]{1,3})(?:(\$?)([1-9]\d{0,6}))?$/i;

export const columnLetters = (column: number): string => {
  let letters = "";
  for (let rest = column + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  return letters;
};

export const readAddress = (text: string): Address | null => {
  const match = ADDRESS.exec(text);
  if (!match) return null;
  let column = 0;
  for (const letter of match[2]!.toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  return {
    column: column - 1,
    ...(match[4] ? { row: Number(match[4]) - 1 } : {}),
    ...(match[1] ? { fixedColumn: true } : {}),
    ...(match[3] ? { fixedRow: true } : {}),
  };
};

export const writeAddress = (address: Address): string =>
  `${address.fixedColumn ? "$" : ""}${columnLetters(address.column)}${
    address.row === undefined ? "" : `${address.fixedRow ? "$" : ""}${address.row + 1}`
  }`;

// =============================================================================
// Tree
// =============================================================================

export type BinOp = "&" | "+" | "-" | "*" | "/" | "^" | "==" | "!=" | "<" | "<=" | ">" | ">=";

/** `from` and `to` are places in the source; `list` marks an argument that means many cells, such as the one of SUM. */
type Span = { from: number; to: number; list?: true };
/** A bare or quoted word: a title, or else a letter or an address unless it stands in backticks. */
export type NameNode = Span & { kind: "col"; name: string; quoted: boolean };
export type RangeNode = Span & { kind: "range"; start: Address; end: Address };
export type CellNode = Span & { kind: "cell"; address: Address & { row: number } };
export type GoneNode = Span & { kind: "gone" };
export type ReferenceNode = NameNode | RangeNode | CellNode | GoneNode;

export type AST =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "call"; name: string; args: AST[] }
  | { kind: "binop"; op: BinOp; left: AST; right: AST }
  | { kind: "neg"; operand: AST }
  | ReferenceNode;

export type ParsedFormula = {
  kind: "formula";
  ast: AST;
  /** Every name, address and range in the order of the source. */
  references: ReferenceNode[];
  /** Names of the called functions, in capitals. */
  calls: ReadonlySet<string>;
};

/** Which arguments of a function mean many cells. Everywhere else a name or a letter is the cell of the own row. */
const LIST_ARGUMENTS: Record<string, (index: number) => boolean> = {
  ...Object.fromEntries(
    ["SUM", "AVG", "MEAN", "MIN", "MAX", "COUNT", "MEDIAN", "UNIQUE", "STDEV", "PRODUCT", "COUNTIF", "JOIN"].map((name) => [
      name,
      (index: number) => index === 0,
    ]),
  ),
  SUMIF: (index) => index < 2,
  SUMIFS: (index) => index === 0 || index % 2 === 1,
  COUNTIFS: (index) => index % 2 === 0,
  LOOKUP: (index) => index === 1 || index === 2,
  RANK: (index) => index === 1,
};

// =============================================================================
// Lexer
// =============================================================================

/** `UNKNOWN` is what no formula holds: a sign without a meaning, or a text and a name whose end is still missing. */
type TokenKind =
  | "NUMBER"
  | "STRING"
  | "IDENT"
  | "ADDRESS"
  | "GONE"
  | "LPAREN"
  | "RPAREN"
  | "SEPARATOR"
  | "COLON"
  | "OPERATOR"
  | "UNKNOWN"
  | "EOF";
type Token = { kind: TokenKind; value: string; from: number; to: number; quoted?: true };

const isDigit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
const SPACE = /\s/;
const WORD = /[a-zA-Z_][a-zA-Z0-9_]*/y;
/** Only with a `$`; without one it is a word that may also be the title of a column. */
const FIXED_ADDRESS = /(?:\$[a-zA-Z]{1,3}(?:\$?[1-9]\d{0,6})?|[a-zA-Z]{1,3}\$[1-9]\d{0,6})(?![a-zA-Z0-9_$])/y;
const OPERATORS: Record<string, BinOp> = {
  "==": "==",
  "!=": "!=",
  "<>": "!=",
  "<=": "<=",
  ">=": ">=",
  "=": "==",
  "<": "<",
  ">": ">",
  "&": "&",
  "+": "+",
  "-": "-",
  "*": "*",
  "/": "/",
  "^": "^",
};

const matchAt = (pattern: RegExp, source: string, at: number): string | undefined => {
  pattern.lastIndex = at;
  return pattern.exec(source)?.[0];
};

/** Every word up to the end, and the first thing that is wrong. */
const tokenize = (source: string, start: number, end: number): { tokens: Token[]; error?: SyntaxError } => {
  const tokens: Token[] = [];
  let error: SyntaxError | undefined;
  // Open parentheses, true for those of a function. Inside a function a comma separates, elsewhere it can start decimals.
  const open: boolean[] = [];
  let calls = 0;
  let i = start;
  const push = (kind: TokenKind, value: string, to: number, quoted?: true) => {
    tokens.push({ kind, value, from: i, to, ...(quoted ? { quoted } : {}) });
    i = to;
  };
  while (i < end) {
    const c = source[i]!;
    if (SPACE.test(c)) {
      i++;
    } else if (c === "(") {
      const call = tokens.at(-1)?.kind === "IDENT";
      open.push(call);
      if (call) calls++;
      push("LPAREN", c, i + 1);
    } else if (c === ")") {
      if (open.pop()) calls--;
      push("RPAREN", c, i + 1);
    } else if (c === "," || c === ";") {
      push("SEPARATOR", c, i + 1);
    } else if (c === ":") {
      push("COLON", c, i + 1);
    } else if (c === "#" && source.slice(i, i + GONE.length).toUpperCase() === GONE) {
      push("GONE", GONE, i + GONE.length);
    } else if (c === '"' || c === "`") {
      // A text, or a name in backticks for titles with spaces and signs. `\"`, `` \` `` and `\\` are escapes.
      let j = i + 1;
      let value = "";
      while (j < end && source[j] !== c) {
        if (source[j] === "\\" && j + 1 < end && (source[j + 1] === c || source[j + 1] === "\\")) j++;
        value += source[j];
        j++;
      }
      if (j >= end) {
        error ??= fail(`Unterminated ${c === '"' ? "string" : "backtick-quoted identifier"} starting at position ${i - start}`);
        push("UNKNOWN", value, end, c === "`" ? true : undefined);
      } else push(c === '"' ? "STRING" : "IDENT", value, j + 1, c === "`" ? true : undefined);
    } else if (isDigit(c) || (c === "." && isDigit(source[i + 1]))) {
      let j = i;
      while (isDigit(source[j])) j++;
      if (source[j] === "." || (calls === 0 && source[j] === "," && isDigit(source[j + 1]))) {
        j++;
        while (isDigit(source[j])) j++;
      }
      push("NUMBER", source.slice(i, j).replace(",", "."), j);
    } else {
      const address = matchAt(FIXED_ADDRESS, source, i);
      const word = address ?? matchAt(WORD, source, i);
      const operator = OPERATORS[source.slice(i, i + 2)] ? source.slice(i, i + 2) : c;
      if (word) push(address ? "ADDRESS" : "IDENT", word, i + word.length);
      else if (Object.hasOwn(OPERATORS, operator)) push("OPERATOR", OPERATORS[operator]!, i + operator.length);
      else {
        error ??= fail(`Unexpected character "${c}" at position ${i - start}`);
        push("UNKNOWN", c, i + 1);
      }
    }
  }
  tokens.push({ kind: "EOF", value: "", from: end, to: end });
  return { tokens, error };
};

/** What one word names. `$E$4` is always an address, also when a column has the title E4. */
const wordReference = (token: Token): NameNode | CellNode | RangeNode => {
  const { from, to } = token;
  if (token.kind === "IDENT") return { kind: "col", name: token.value, quoted: !!token.quoted, from, to };
  const address = readAddress(token.value)!;
  return address.row === undefined
    ? { kind: "range", start: address, end: address, from, to }
    : { kind: "cell", address: { ...address, row: address.row }, from, to };
};

/** The range between two words with a colon; null when they are no two ends of one. */
const rangeReference = (first: Token, second: Token): RangeNode | null => {
  const start = first.quoted ? null : readAddress(first.value);
  const end = (second.kind === "IDENT" || second.kind === "ADDRESS") && !second.quoted ? readAddress(second.value) : null;
  if (!start || !end || (start.row === undefined) !== (end.row === undefined)) return null;
  return { kind: "range", start, end, from: first.from, to: second.to };
};

// =============================================================================
// Parser — recursive descent, weakest operator first
// =============================================================================

const LEVELS: readonly (readonly BinOp[])[] = [["==", "!=", "<", "<=", ">", ">="], ["&"], ["+", "-"], ["*", "/"], ["^"]];

class FormulaSyntaxError extends Error {
  constructor(readonly error: SyntaxError) {
    super(error.message);
  }
}
const refuse = (message: string, code?: SyntaxError["code"]): never => {
  throw new FormulaSyntaxError(fail(message, code));
};

class Parser {
  private at = 0;
  private depth = 0;
  readonly references: ReferenceNode[] = [];
  readonly calls = new Set<string>();
  constructor(
    private readonly tokens: Token[],
    private readonly start: number,
  ) {}

  private peek(): Token {
    return this.tokens[this.at]!;
  }

  private take(kind: TokenKind): Token | undefined {
    const token = this.peek();
    if (token.kind !== kind) return undefined;
    this.at++;
    return token;
  }

  private nested<Result>(parse: () => Result): Result {
    if (++this.depth > MAX_FORMULA_DEPTH) refuse(`Formula is nested deeper than ${MAX_FORMULA_DEPTH} levels`, "TOO_DEEP");
    const result = parse();
    this.depth--;
    return result;
  }

  private reference<Node extends ReferenceNode>(node: Node): Node {
    this.references.push(node);
    return node;
  }

  parse(): AST {
    const ast = this.binary(0);
    const rest = this.peek();
    if (rest.kind !== "EOF") refuse(`Unexpected "${rest.value}" after end of formula`);
    return ast;
  }

  private binary(level: number): AST {
    const operators = LEVELS[level];
    if (!operators) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      const token = this.peek();
      const op = token.kind === "OPERATOR" ? operators.find((candidate) => candidate === token.value) : undefined;
      if (!op) return left;
      this.at++;
      left = { kind: "binop", op, left, right: this.binary(level + 1) };
    }
  }

  private unary(): AST {
    const token = this.peek();
    if (token.kind !== "OPERATOR" || token.value !== "-") return this.primary();
    this.at++;
    return { kind: "neg", operand: this.nested(() => this.unary()) };
  }

  private primary(): AST {
    const token = this.peek();
    this.at++;
    switch (token.kind) {
      case "NUMBER":
        return { kind: "num", value: Number.parseFloat(token.value) };
      case "STRING":
        return { kind: "str", value: token.value };
      case "GONE":
        return this.reference({ kind: "gone", from: token.from, to: token.to });
      case "LPAREN": {
        const inner = this.nested(() => this.binary(0));
        if (!this.take("RPAREN")) refuse(`Expected ")" after expression`);
        return inner;
      }
      case "IDENT":
      case "ADDRESS":
        if (token.kind === "IDENT" && this.take("LPAREN")) return this.call(token.value);
        if (this.peek().kind === "COLON") return this.range(token);
        return this.reference(wordReference(token));
      case "EOF":
        return refuse("Unexpected end of formula");
      default:
        return refuse(`Unexpected "${token.value}" at position ${token.from - this.start}`);
    }
  }

  private call(name: string): AST {
    const known = name.toUpperCase();
    this.calls.add(known);
    const args: AST[] = [];
    if (this.peek().kind !== "RPAREN")
      do {
        const arg = this.nested(() => this.binary(0));
        if ("from" in arg && LIST_ARGUMENTS[known]?.(args.length)) arg.list = true;
        args.push(arg);
      } while (this.take("SEPARATOR"));
    if (!this.take("RPAREN")) refuse(`Expected ")" or "," in function call to "${name}"`);
    return { kind: "call", name, args };
  }

  private range(first: Token): AST {
    this.at++;
    const second = this.peek();
    const range = rangeReference(first, second);
    if (!range) return refuse(`"${first.value}:${second.value}" is not a range such as D2:D5 or E:E`);
    this.at++;
    return this.reference(range);
  }
}

/** Reads a formula with its leading `=`. Never throws, and never takes long: length and depth are limited. */
export const parseFormula = (source: string): ParsedFormula | SyntaxError => {
  if (!source.startsWith("=")) return fail(`Formula must start with "="`);
  if (source.length > MAX_FORMULA_LENGTH) return fail(`Formula is longer than ${MAX_FORMULA_LENGTH} characters`, "TOO_LONG");
  const start = source.length - source.slice(1).trimStart().length;
  const end = source.trimEnd().length;
  if (start >= end) return fail("Empty formula");
  const { tokens, error } = tokenize(source, start, end);
  if (error) return error;
  const parser = new Parser(tokens, start);
  try {
    return { kind: "formula", ast: parser.parse(), references: parser.references, calls: parser.calls };
  } catch (error) {
    if (error instanceof FormulaSyntaxError) return error.error;
    throw error;
  }
};

/** One place in a formula that is still being written. */
export type FormulaPlace = {
  /** An address or a name can stand here. */
  free: boolean;
  /** Behind `D2:`, where only the other end of the range can stand: its first end. */
  rangeFrom?: Address;
  /** The name that ends here: where it starts, what it says so far, and whether it stands in a backtick. */
  word?: { from: number; text: string; quoted: boolean };
  /** The innermost function around this place, in capitals, and which of its arguments it is. */
  call?: { name: string; argument: number; list: boolean };
};

/**
 * What can be read of a formula while a person writes it: its addresses, also when its end is missing, and what fits at a
 * place. A complete formula has the same references here as in `parseFormula`.
 */
export const readFormula = (source: string): { references: ReferenceNode[]; at: (place: number) => FormulaPlace } => {
  const length = Math.min(source.length, MAX_FORMULA_LENGTH);
  const { tokens } = source.startsWith("=") ? tokenize(source, 1, length) : { tokens: [] };
  const references: ReferenceNode[] = [];
  /** The open parentheses behind each token; those of a function count their arguments. */
  const around: ({ name: string; argument: number } | null)[][] = [];
  let open: ({ name: string; argument: number } | null)[] = [];
  const isList = (call: { name: string; argument: number } | null | undefined) => !!call && !!LIST_ARGUMENTS[call.name]?.(call.argument);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const before = tokens[i - 1];
    const next = tokens[i + 1];
    if (token.kind === "LPAREN") open = [...open, before?.kind === "IDENT" ? { name: before.value.toUpperCase(), argument: 0 } : null];
    else if (token.kind === "RPAREN") open = open.slice(0, -1);
    else if (token.kind === "SEPARATOR") {
      const call = open.at(-1);
      if (call) open = [...open.slice(0, -1), { ...call, argument: call.argument + 1 }];
    } else if (token.kind === "GONE") references.push({ kind: "gone", from: token.from, to: token.to });
    else if ((token.kind === "IDENT" || token.kind === "ADDRESS") && !(token.kind === "IDENT" && next?.kind === "LPAREN")) {
      const range = next?.kind === "COLON" && tokens[i + 2] ? rangeReference(token, tokens[i + 2]!) : null;
      const node = range ?? wordReference(token);
      const end = range ? i + 2 : i;
      const after = tokens[end + 1]?.kind;
      // The whole argument is this one reference.
      if (
        isList(open.at(-1)) &&
        (before?.kind === "LPAREN" || before?.kind === "SEPARATOR") &&
        (after === "SEPARATOR" || after === "RPAREN" || after === "EOF")
      )
        node.list = true;
      references.push(node);
      for (; i < end; i++) around.push(open);
    }
    around.push(open);
  }
  const callAt = (index: number): Pick<FormulaPlace, "call"> => {
    const call = around[index]?.findLast((open) => open !== null);
    return call ? { call: { ...call, list: isList(around[index]?.at(-1)) } } : {};
  };
  const at = (place: number): FormulaPlace => {
    if (place < 1 || place > length || !tokens.length) return { free: false };
    let index = tokens.findLastIndex((token) => token.kind !== "EOF" && token.to <= place);
    const inside = tokens[index + 1];
    // An unfinished name reaches up to the end, so the caret can only stand in it.
    const unfinished = [tokens[index], inside].find((token) => token?.kind === "UNKNOWN" && token.quoted && token.from < place);
    if (!unfinished && inside && inside.from < place) return { free: false, ...callAt(index) };
    if (unfinished && unfinished === tokens[index]) index--;
    const next = tokens[unfinished ? index + 2 : index + 1];
    const clear = (at: number) => {
      const before = tokens[at];
      if (!before || before.kind === "OPERATOR" || before.kind === "LPAREN") return true;
      // Outside of a function nothing has a second argument.
      return before.kind === "SEPARATOR" && !!around[at]?.at(-1);
    };
    const ending = !next || ["EOF", "OPERATOR", "RPAREN", "SEPARATOR"].includes(next.kind);
    const word = unfinished ?? tokens[index];
    if (word && word.to >= place && (unfinished || (word.kind === "IDENT" && !word.quoted))) {
      const first = unfinished ? index : index - 1;
      if (!clear(first)) return { free: false, ...callAt(first) };
      const quoted = !!word.quoted;
      return {
        free: false,
        ...callAt(first),
        ...(ending ? { word: { from: word.from, text: source.slice(word.from + (quoted ? 1 : 0), place), quoted } } : {}),
      };
    }
    const colon = tokens[index]?.kind === "COLON" && tokens[index - 1];
    if (colon && ending && !colon.quoted && (colon.kind === "IDENT" || colon.kind === "ADDRESS")) {
      const rangeFrom = readAddress(colon.value);
      if (rangeFrom) return { free: true, rangeFrom, ...callAt(index) };
    }
    return { free: clear(index) && ending, ...callAt(index) };
  };
  const parsed = parseFormula(source);
  return { references: parsed.kind === "formula" ? parsed.references : references, at };
};

// =============================================================================
// What a word means
// =============================================================================

/** The column of each title, in lower case. The first of two equal titles counts. */
export const titleColumns = (headers: readonly string[]): ReadonlyMap<string, number> => {
  const columns = new Map<string, number>();
  for (const [column, title] of headers.entries()) {
    const key = title.toLowerCase();
    if (!columns.has(key)) columns.set(key, column);
  }
  return columns;
};

export type NameMeaning = { kind: "column"; column: number; title: boolean } | { kind: "cell"; column: number; row: number };

/** A title wins; then a letter or an address of a column that the table has. */
export const meaningOf = (node: NameNode, titles: ReadonlyMap<string, number>, columns: number): NameMeaning | null => {
  const titled = titles.get(node.name.toLowerCase());
  if (titled !== undefined) return { kind: "column", column: titled, title: true };
  const address = node.quoted ? null : readAddress(node.name);
  if (!address || address.column >= columns) return null;
  return address.row === undefined
    ? { kind: "column", column: address.column, title: false }
    : { kind: "cell", column: address.column, row: address.row };
};
