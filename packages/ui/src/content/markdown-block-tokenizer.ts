import { Lexer, type Token, Tokenizer, type Tokens } from "marked";

/** End of the line that starts at `from`, without its line break. */
const lineEnd = (source: string, from: number): number => {
  const end = source.indexOf("\n", from);
  return end < 0 ? source.length : end;
};

/**
 * Length of the paragraph that starts `source`. It asks marked's rule about one line after the other: whether a line ends
 * the paragraph shows in that line and the next one, the second line of a table.
 */
const paragraphLength = (source: string, rule: RegExp): number => {
  let end = lineEnd(source, 0);
  while (end > 0 && end < source.length) {
    const next = lineEnd(source, end + 1);
    if (rule.exec(`x${source.slice(end, lineEnd(source, next + 1) + 1)}`)?.[0] === "x") break;
    end = next;
  }
  return end;
};

/** The heading with a line of `=` or `-` below it that starts `source`, as marked's rule reads it. */
const underlinedHeading = (source: string): string[] | null => {
  const rule = Lexer.rules.block.gfm.lheading;
  const underline = /\n {0,3}(=+|-+)[ \t]*(?:\n+|$)/y;
  let end = lineEnd(source, 0);
  if (!rule.test(`${source.slice(0, end)}\n=`)) return null;
  while (end < source.length) {
    underline.lastIndex = end;
    const found = underline.exec(source);
    if (found) return [source.slice(0, underline.lastIndex), source.slice(0, end), found[1]!];
    const next = lineEnd(source, end + 1);
    if (!rule.test(`x${source.slice(end, next)}\n=`)) return null;
    end = next;
  }
  return null;
};

/** A rule that reads line by line. */
class LineRule extends RegExp {
  constructor(private readonly read: (source: string) => string[] | null) {
    super("");
  }
  override exec(source: string): RegExpExecArray | null {
    const [raw, ...groups] = this.read(source) ?? [];
    return raw ? Object.assign([raw, ...groups] as [string, ...string[]], { index: 0, input: source }) : null;
  }
}

export const PARAGRAPH_BY_LINE = new LineRule((source) => {
  const raw = source.slice(0, paragraphLength(source, Lexer.rules.block.gfm.paragraph));
  return [raw, raw];
});

const LINE_RULES = {
  lheading: new LineRule(underlinedHeading),
  paragraph: PARAGRAPH_BY_LINE,
};

/** Stands in for the lexer of a list, whose lines alone tell where it ends. */
const unread = Object.assign(new Lexer({ gfm: true }), { blockTokens: () => [] });

/** The spaces up to the next tab stops in place of the tabs of `whitespace`, which starts at `column`. */
const expandTabs = (whitespace: string, column: number): string => {
  let expanded = "";
  for (const char of whitespace) expanded += char === "\t" ? " ".repeat(4 - ((column + expanded.length) % 4)) : char;
  return expanded;
};

const QUOTE_LINE = /^ {0,3}>/;

/** No text nests its quotes deeper on purpose; below that depth, every line that may continue a quote does. */
const MAX_DEPTH = 100;

/** Blocks that a line without `>` below them cannot continue. */
const ENDS_QUOTE = new Set(["code", "heading", "hr", "html", "table"]);

/** Line `index` of a text, or undefined below its end. */
type LineAt = (index: number) => string | undefined;

/** The lines of `source` and then those of `below`, each read when somebody asks for it. */
const readLines = (source: string, below?: LineAt) => {
  const lines: string[] = [];
  let offset = 0;
  /** How many lines `source` has, once all of them are read. */
  let own = Number.POSITIVE_INFINITY;
  const lineAt: LineAt = (index) => {
    while (lines.length <= index) {
      if (lines.length < own) {
        const end = lineEnd(source, offset);
        lines.push(source.slice(offset, end));
        if (end === source.length) own = lines.length;
        offset = end + 1;
      } else {
        const line = below?.(lines.length - own);
        if (line === undefined) return undefined;
        lines.push(line);
      }
    }
    return lines[index];
  };
  return { lines, lineAt, own: () => own };
};

/** Those of the lines that belong to the quote that starts with line 0. A line without `>` can only continue a paragraph. */
const quoteLines = (lineAt: LineAt): LineAt => {
  let length = 0;
  let ended = false;
  let paragraph = false;
  return (index) => {
    while (!ended && length <= index) {
      const line = lineAt(length);
      const sign = line === undefined ? null : QUOTE_LINE.exec(line);
      // Only spaces and tabs leave a line empty in Markdown; a no-break space is a word.
      if (sign) paragraph = /[^ \t]/.test(line!.slice(sign[0].length));
      else if (line === undefined || !paragraph) ended = true;
      else {
        const lineBreak = lineAt(length + 1) === undefined ? "" : "\n";
        ended = Lexer.rules.block.gfm.blockquote.exec(`> x\n${line}${lineBreak}`)![0].length === 4;
      }
      if (!ended) length++;
    }
    return index < length ? lineAt(index) : undefined;
  };
};

/**
 * marked's tokenizer for finding out where the blocks of a GFM document start and end, not for rendering them: it has the
 * same blocks and reads them line by line. What a list or a quote holds stays unread, unless a line without `>`
 * follows in a quote, because only the last block above that line tells whether it belongs to the quote.
 */
export class BlockTokenizer extends Tokenizer {
  private depth = 0;

  /** The lines below the text that is read inside a quote. A quote at the end of that text goes on with them. */
  private below: LineAt | undefined;

  /** How many of them the last quote took. */
  private taken = 0;

  override list(source: string): Tokens.List | undefined {
    const lexer = this.lexer;
    this.lexer = unread;
    const list = super.list(source);
    this.lexer = lexer;
    return list;
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    if (!QUOTE_LINE.test(source)) return undefined;
    const { below, depth } = this;
    const { state } = this.lexer;
    const { top } = state;
    const { lines, lineAt, own } = readLines(source, below);
    const quoted = quoteLines(lineAt);
    const signed = (index: number) => QUOTE_LINE.test(quoted(index) ?? "");
    const texts: string[] = [];
    const tokens: Token[] = [];
    let at = 0;
    while (quoted(at) !== undefined) {
      // As marked reads a quote: the lines without `>`, then those with one, up to the next line without one.
      const start = at;
      while (quoted(at) !== undefined && !signed(at)) at++;
      while (signed(at)) at++;
      const text = this.withoutSigns(lines.slice(start, at).join("\n"));
      texts.push(text);
      if (quoted(at) === undefined) break;
      const next = at;
      const inside: LineAt = (index) => quoted(index)?.replace(this.rules.other.blockquoteSetextReplace2, "");
      this.below = depth < MAX_DEPTH ? (index) => inside(next + index) : undefined;
      this.depth++;
      state.top = true;
      this.lexer.blockTokens(text, tokens, true);
      state.top = top;
      this.depth--;
      const last = tokens.at(-1);
      if (last && ENDS_QUOTE.has(last.type)) break;
      if (last?.type === "blockquote") {
        const end = at + (this.below ? this.taken : Number.POSITIVE_INFINITY);
        for (; at < end && quoted(at) !== undefined; at++) texts.push(inside(at)!);
        // marked leaves out an empty line at the very end.
        if (inside(at) === "" && quoted(at + 1) === undefined) at++;
        if (quoted(at) !== undefined && !signed(at)) break;
      } else if (last?.type === "list") {
        at += this.continued(last as Tokens.List, quoted, at);
        if (at > next) texts.push(lines.slice(next, at).join("\n"));
      } else if (last?.type === "paragraph") {
        // The next lines go on with this paragraph, and nobody reads its words.
        last.raw = last.text = "x";
      }
    }
    this.below = below;
    this.taken = Math.max(0, at - own());
    return { type: "blockquote", raw: lines.slice(0, at).join("\n"), tokens, text: texts.join("\n") };
  }

  private withoutSigns(text: string): string {
    const { blockquoteMarkerWhitespace, blockquoteSetextReplace, blockquoteSetextReplace2 } = this.rules.other;
    return text
      .replace(blockquoteMarkerWhitespace, (_, marker: string, whitespace: string) => marker + expandTabs(whitespace, marker.length))
      .replace(blockquoteSetextReplace, "\n    $1")
      .replace(blockquoteSetextReplace2, "");
  }

  /** How many lines from `at` on continue the `list` above them. */
  private continued(list: Tokens.List, quoted: LineAt, at: number): number {
    // A list that ends within the lines read so far does not depend on the next ones.
    for (let size = 8; ; size *= 2) {
      const next: string[] = [];
      for (let line = quoted(at); line !== undefined && next.length < size; line = quoted(at + next.length)) next.push(line);
      const source = `${list.raw}\n${next.join("\n")}`;
      const more = source.slice(list.raw.length + 1, this.list(source)!.raw.length);
      const taken = more ? more.split("\n").length : 0;
      if (taken < next.length - 2 || next.length < size) return taken;
    }
  }
}

/** Connects `tokenizer`, which `options` may have wrapped, to a lexer with the rules above. */
export const blockLexer = (tokenizer: Tokenizer, options: Lexer["options"] = { gfm: true }): Lexer => {
  const lexer = new Lexer({ ...options, tokenizer });
  tokenizer.rules = { ...tokenizer.rules, block: { ...tokenizer.rules.block, ...LINE_RULES } };
  return lexer;
};

export const createBlockTokenizer = (): Tokenizer => {
  const tokenizer = new BlockTokenizer();
  blockLexer(tokenizer);
  return tokenizer;
};
