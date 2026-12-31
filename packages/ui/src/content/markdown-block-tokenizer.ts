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

/** The quote that starts with the first line of `source`. Each line is read once, when somebody asks for it. */
class QuoteLines {
  readonly lines: string[] = [];
  /** Which of the lines that belong to the quote have a `>`. */
  private readonly signs: boolean[] = [];
  private ended = false;
  private paragraph = false;
  private offset = 0;
  /** How many lines `source` has, once all of them are read. The lines of `below` follow them. */
  private own = Number.POSITIVE_INFINITY;

  constructor(
    private readonly source: string,
    private readonly below: LineAt | undefined,
  ) {}

  /** Whether line `index` belongs to the quote. */
  has(index: number): boolean {
    while (!this.ended && this.signs.length <= index) this.readSign(this.lineAt(this.signs.length));
    return index < this.signs.length;
  }

  /** Whether it does and has a `>`. */
  signed(index: number): boolean {
    return this.has(index) && this.signs[index]!;
  }

  /** How many of the first `count` lines are from `below`. */
  borrowed(count: number): number {
    return Math.max(0, count - this.own);
  }

  /** A line without `>` can only continue a paragraph. */
  private readSign(line: string | undefined): void {
    const sign = line === undefined ? null : QUOTE_LINE.exec(line);
    // Only spaces and tabs leave a line empty in Markdown; a no-break space is a word.
    if (sign) this.paragraph = /[^ \t]/.test(line!.slice(sign[0].length));
    else if (line === undefined || !this.paragraph) this.ended = true;
    else {
      const lineBreak = this.lineAt(this.signs.length + 1) === undefined ? "" : "\n";
      this.ended = Lexer.rules.block.gfm.blockquote.exec(`> x\n${line}${lineBreak}`)![0].length === 4;
    }
    if (!this.ended) this.signs.push(sign !== null);
  }

  private lineAt(index: number): string | undefined {
    const { lines, source } = this;
    while (lines.length <= index) {
      if (lines.length < this.own) {
        const end = lineEnd(source, this.offset);
        lines.push(source.slice(this.offset, end));
        if (end === source.length) this.own = lines.length;
        this.offset = end + 1;
      } else {
        const line = this.below?.(lines.length - this.own);
        if (line === undefined) return undefined;
        lines.push(line);
      }
    }
    return lines[index];
  }
}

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
    const quote = new QuoteLines(source, below);
    const { lines } = quote;
    const texts: string[] = [];
    const tokens: Token[] = [];
    let at = 0;
    while (quote.has(at)) {
      // As marked reads a quote: the lines without `>`, then those with one, up to the next line without one.
      const start = at;
      while (quote.has(at) && !quote.signed(at)) at++;
      while (quote.signed(at)) at++;
      const text = this.withoutSigns(lines.slice(start, at).join("\n"));
      texts.push(text);
      if (!quote.has(at)) break;
      const next = at;
      const inside: LineAt = (index) =>
        quote.has(index) ? lines[index]!.replace(this.rules.other.blockquoteSetextReplace2, "") : undefined;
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
        for (; at < end && quote.has(at); at++) texts.push(inside(at)!);
        // marked leaves out an empty line at the very end.
        if (inside(at) === "" && !quote.has(at + 1)) at++;
        if (quote.has(at) && !quote.signed(at)) break;
      } else if (last?.type === "list") {
        at += this.continued(last as Tokens.List, quote, at);
        if (at > next) texts.push(lines.slice(next, at).join("\n"));
      } else if (last?.type === "paragraph") {
        // The next lines go on with this paragraph, and nobody reads its words.
        last.raw = last.text = "x";
      }
    }
    this.below = below;
    this.taken = quote.borrowed(at);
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
  private continued(list: Tokens.List, quote: QuoteLines, at: number): number {
    // A list that ends within the lines read so far does not depend on the next ones.
    for (let size = 8; ; size *= 2) {
      let end = at;
      while (end < at + size && quote.has(end)) end++;
      const source = `${list.raw}\n${quote.lines.slice(at, end).join("\n")}`;
      const more = source.slice(list.raw.length + 1, this.list(source)!.raw.length);
      const taken = more ? more.split("\n").length : 0;
      if (taken < end - at - 2 || end < at + size) return taken;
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
