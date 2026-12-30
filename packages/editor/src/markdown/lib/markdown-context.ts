import { findMarkdownInfoBlocks, type MarkdownInfoBlock, scanMarkdownInfoBlock } from "@k2b/ui";
import { Lexer, Tokenizer } from "marked";
import { isIndentedCodeLine, openingCodeFence } from "./markdown-fences";

export const NOTEBOOK_DIRECTIVE_START = /^ {0,3}:::/;

const NOTEBOOK_DIRECTIVE = /^ {0,3}:::(?:query|toc|data|chart|map)[ \t]*$/;
const lineEnd = (source: string, from: number): number => {
  const end = source.indexOf("\n", from);
  return end < 0 ? source.length : end;
};
const blockTokenizer = () => {
  const tokenizer = new Tokenizer({ gfm: true });
  // Wire the public tokenizer to its lexer without parsing ordinary paragraphs.
  new Lexer({ gfm: true, tokenizer }).blockTokens("");
  return tokenizer;
};

const container = (source: string, line: string, tokenizer: Tokenizer) => {
  if (isIndentedCodeLine(line)) return tokenizer.code(source);
  if (openingCodeFence(line)) return tokenizer.fences(source);
  if (/^ {0,3}(?:[-+*][ \t]|\d{1,9}[.)][ \t])/.test(line)) return tokenizer.list(source);
  if (/^ {0,3}>/.test(line)) return tokenizer.blockquote(source);
  if (/^ {0,3}</.test(line)) return tokenizer.html(source);
};

/** Notices follow the shared `@k2b/ui` info-block grammar; query, toc, data, and chart blocks end at the next `:::`. */
const directiveLength = (source: string): number | null => {
  const notice = scanMarkdownInfoBlock(source);
  if (notice) return notice.length;
  const firstEnd = lineEnd(source, 0);
  if (!NOTEBOOK_DIRECTIVE.test(source.slice(0, firstEnd))) return null;
  let offset = Math.min(firstEnd + 1, source.length);
  while (offset < source.length) {
    const end = lineEnd(source, offset);
    if (/^ {0,3}:::[ \t]*$/.test(source.slice(offset, end))) return Math.min(end + 1, source.length);
    offset = Math.min(end + 1, source.length);
  }
  return source.length;
};

/** Exact outer directive extent, shared by the renderer and source scanners. */
export const notebookDirectiveLength = (source: string): number | null => directiveLength(source);

const NOTICE_QUOTE = /^ {0,3}>[ \t]*\[!/m;

/** The last note and its notices: an editor asks several times about the same text after each key. */
let lastQuotes: { source: string; quotes: ReadonlyMap<number, MarkdownInfoBlock> } | undefined;

/** The notices in the form of a quote (`> [!word]`) by the offset where each starts. Only the shared reader knows them. */
export const noticeQuotes = (source: string): ReadonlyMap<number, MarkdownInfoBlock> => {
  if (!NOTICE_QUOTE.test(source)) return new Map();
  if (lastQuotes?.source !== source) {
    const quotes = findMarkdownInfoBlocks(source).filter(({ word }) => word !== undefined);
    lastQuotes = { source, quotes: new Map(quotes.map((quote) => [quote.from, quote])) };
  }
  return lastQuotes.quotes;
};

/**
 * Zero-based source lines where document-level notebook blocks cannot start. A notice starts at its first line, so that
 * line is not among them; every line of an ordinary quote is.
 */
export const literalMarkdownLines = (source: string): ReadonlySet<number> => {
  const normalized = source.replace(/\r\n?/g, "\n");
  const tokenizer = blockTokenizer();
  const literal = new Set<number>();
  const quotes = noticeQuotes(normalized);
  const quoteStarts = [...quotes.keys()];
  let nextQuote = 0;
  let offset = 0;
  let lineNumber = 0;
  while (offset < normalized.length) {
    const end = lineEnd(normalized, offset);
    const line = normalized.slice(offset, end);
    while (quoteStarts[nextQuote]! < offset) nextQuote++;
    const directive =
      quotes.get(offset)?.length ?? (NOTEBOOK_DIRECTIVE_START.test(line) ? directiveLength(normalized.slice(offset)) : null);
    const token =
      directive === null && /^(?:[ \t]|[-+*\d><`~])/.test(line) ? container(normalized.slice(offset), line, tokenizer) : undefined;
    // This scan takes a line such as `<b>` within a paragraph for a block; a notice after it still starts where it starts.
    const length = directive ?? (token && Math.min(token.raw.length, (quoteStarts[nextQuote] ?? normalized.length) - offset));
    if (length) {
      const raw = normalized.slice(offset, offset + length);
      const newlines = raw.split("\n").length - 1;
      const count = newlines + (raw.endsWith("\n") ? 0 : 1);
      for (let index = directive === null ? 0 : 1; index < count; index++) literal.add(lineNumber + index);
      lineNumber += newlines;
      offset += length;
    } else {
      lineNumber++;
      offset = Math.min(end + 1, normalized.length);
    }
  }
  return literal;
};

/** A notice in the form of a quote with a space for each sign of the quote, so every offset of its text stays. */
export const withoutQuoteSigns = (quote: string): string => quote.replace(/^ {0,3}>[ \t]?/gm, (signs) => " ".repeat(signs.length));

/**
 * The text with each notice in the form of a quote as `withoutQuoteSigns` writes it: what reads single lines, such as
 * tasks, finds the same in it as between `:::`.
 */
export const withoutNoticeQuotes = (source: string): string => {
  const quotes = noticeQuotes(source);
  if (!quotes.size) return source;
  const literal = literalMarkdownLines(source);
  let text = "";
  let at = 0;
  let line = 0;
  for (const [from, { length }] of quotes) {
    const before = source.slice(at, from);
    line += before.split("\n").length - 1;
    const quote = source.slice(from, from + length);
    text += before + (literal.has(line) ? quote : withoutQuoteSigns(quote));
    line += quote.split("\n").length - 1;
    at = from + length;
  }
  return text + source.slice(at);
};
