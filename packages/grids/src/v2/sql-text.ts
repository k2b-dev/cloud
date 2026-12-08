/**
 * The text of a SQL console query, read as SQLite reads it: words, quoted names, strings, numbers, comments. The
 * console needs no grammar, only to know which names a query uses, where they stand and what is a comment, so it can
 * keep the base's internal tables out, put the read views in front and say where an error is.
 */

export type SqlTokenKind = "word" | "ident" | "string" | "blob" | "number" | "param" | "comment" | "space" | "op";

export type SqlToken = {
  kind: SqlTokenKind;
  /** The token as written. */
  text: string;
  /** A name without its quotes; the text otherwise. */
  value: string;
  /** Offsets into the query, in UTF-16 code units. */
  start: number;
  end: number;
};

const WORD_START = /[A-Za-z_\u0080-￿]/;
const WORD = /[A-Za-z0-9_$\u0080-￿]/;
const QUOTE_END: Record<string, string> = { '"': '"', "`": "`", "[": "]" };

/** Reads a quoted run from `start` (at the opening quote); a doubled closing quote stays in it, except for `[...]`. */
const quoted = (sql: string, start: number, close: string): number => {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === close) {
      if (close !== "]" && sql[i + 1] === close) i += 2;
      else return i + 1;
    } else i++;
  }
  return sql.length;
};

const unquote = (text: string): string => {
  const open = text[0]!;
  const close = QUOTE_END[open] ?? open;
  const inner = text.endsWith(close) && text.length > 1 ? text.slice(1, -1) : text.slice(1);
  return close === "]" ? inner : inner.replaceAll(close + close, close);
};

/** Every token of `sql`, spaces and comments included, so the tokens put together are the text again. */
export function tokenize(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  const push = (kind: SqlTokenKind, end: number, value?: string) => {
    const text = sql.slice(i, end);
    tokens.push({ kind, text, value: value ?? text, start: i, end });
    i = end;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < sql.length && /\s/.test(sql[j]!)) j++;
      push("space", j);
    } else if (c === "-" && next === "-") {
      const nl = sql.indexOf("\n", i);
      push("comment", nl < 0 ? sql.length : nl);
    } else if (c === "/" && next === "*") {
      const close = sql.indexOf("*/", i + 2);
      push("comment", close < 0 ? sql.length : close + 2);
    } else if (c === "'") {
      push("string", quoted(sql, i, "'"));
    } else if ((c === "x" || c === "X") && next === "'") {
      const end = quoted(sql, i + 1, "'");
      push("blob", end);
    } else if (c === '"' || c === "`" || c === "[") {
      const end = quoted(sql, i, QUOTE_END[c]!);
      push("ident", end, unquote(sql.slice(i, end)));
    } else if (/[0-9]/.test(c) || (c === "." && next !== undefined && /[0-9]/.test(next))) {
      let j = i + 1;
      while (j < sql.length && /[0-9A-Za-z_.]/.test(sql[j]!)) j++;
      push("number", j);
    } else if (c === "?" || ((c === ":" || c === "@" || c === "$") && next !== undefined && WORD.test(next))) {
      let j = i + 1;
      while (j < sql.length && WORD.test(sql[j]!)) j++;
      push("param", j);
    } else if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < sql.length && WORD.test(sql[j]!)) j++;
      push("word", j);
    } else {
      push("op", i + 1);
    }
  }
  return tokens;
}

/** Tokens that carry meaning: no spaces, no comments. */
export const significant = (tokens: readonly SqlToken[]) => tokens.filter((t) => t.kind !== "space" && t.kind !== "comment");

/** A name a query uses: a plain word or a quoted name, lower case. Keywords are words too; callers decide. */
export const nameOf = (token: SqlToken): string | null =>
  token.kind === "word" || token.kind === "ident" ? token.value.toLowerCase() : null;

/** Line and character (both from 1) of an offset, as an editor counts them. */
export function positionOf(sql: string, offset: number): { line: number; column: number } {
  const before = sql.slice(0, Math.max(0, Math.min(offset, sql.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: [...lines[lines.length - 1]!].length + 1 };
}

/** The text without comments, a comment kept as one space so words around it stay apart. */
export const withoutComments = (tokens: readonly SqlToken[]) => tokens.map((t) => (t.kind === "comment" ? " " : t.text)).join("");
