import { Lexer, type Token, Tokenizer, type Tokens, type TokensList } from "marked";
import { withSigns } from "./markdown-signs";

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

/** The heading with a line of `=` or `-` below it that starts `source`, as marked's `rule` reads it. */
const underlinedHeading = (source: string, rule: RegExp): string[] | null => {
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

const paragraphByLine = (ruleFor: (source: string) => RegExp) =>
  new LineRule((source) => {
    const raw = source.slice(0, paragraphLength(source, ruleFor(source)));
    return [raw, raw];
  });

const { gfm, normal } = Lexer.rules.block;

export const PARAGRAPH_BY_LINE = paragraphByLine(() => gfm.paragraph);

/** Whether `source` starts like a table. Once marked reads a paragraph there, no table follows in it. */
const startsLikeTable = (source: string): boolean => {
  const lines = `x\n${source.slice(0, lineEnd(source, lineEnd(source, 0) + 1) + 1)}`;
  return gfm.paragraph.exec(lines)?.[0] === "x" && normal.paragraph.exec(lines)?.[0] !== "x";
};

const LINE_RULES = {
  // `blockquote()` below finds the lines of a quote itself. This rule is for a source that holds one quote and nothing else.
  blockquote: new LineRule((source) => [source]),
  lheading: new LineRule((source) => underlinedHeading(source, gfm.lheading)),
  lheadingAfterDef: new LineRule((source) => underlinedHeading(source, gfm.lheadingAfterDef)),
  paragraph: paragraphByLine((source) => (startsLikeTable(source) ? normal : gfm).paragraph),
};

/** Signs of quotes and lists at the start of a line, with the space around them. */
const SIGNS = /^(?:[ \t>]|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t]))*/;

/** Spaces up to the next tab stop in place of each tab among the signs of `line`. */
const expandTabs = (line: string): string => {
  if (!line.includes("\t")) return line;
  const signs = SIGNS.exec(line)![0];
  let expanded = "";
  for (const char of signs) expanded += char === "\t" ? " ".repeat(4 - (expanded.length % 4)) : char;
  return expanded + line.slice(signs.length);
};

const QUOTE_LINE = /^ {0,3}>/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;

/** No text nests its quotes deeper on purpose; below that depth, every line that may continue a quote does. */
const MAX_DEPTH = 100;

/** Blocks that a line without `>` below them cannot continue. */
const ENDS_QUOTE = new Set(["code", "heading", "hr", "html", "table"]);

/**
 * Lists in quotes rarely hold more text than this, counted anew on every level; beyond that, a line without a sign goes on
 * with the list.
 */
const LIST_TEXT = 20_000;
const EACH_TEXT = 100;

/** Stands for text that nobody reads: a line without a sign can continue it. */
const UNREAD: Token = { type: "text", raw: "x", text: "x" };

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
    if (sign) {
      const text = line!.slice(sign[0].length);
      // Only spaces and tabs leave a line empty in Markdown; a no-break space is a word. Code in the first line is no paragraph.
      this.paragraph = /[^ \t]/.test(text) && (this.signs.length > 0 || !text.startsWith("     "));
    } else if (line === undefined || !this.paragraph) this.ended = true;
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

  /** Whether the text is inside a list whose last block decides about the lines below it. */
  private listed = false;

  /** Whether a line without a sign can continue a list in a quote. */
  private readonly goesOn = new WeakMap<Token, () => boolean>();

  /** How much of that text is left. */
  private left = LIST_TEXT;

  /** The lines below the text that is read inside a quote. A quote at the end of that text goes on with them. */
  private below: LineAt | undefined;

  /** How many of them the last quote took. */
  private taken = 0;

  override list(source: string): Tokens.List | undefined {
    const { depth, lexer } = this;
    const { state } = lexer;
    let item = "";
    let start = {};
    const blockTokens = (text: string): TokensList => {
      item = text;
      start = { lineColumn: state.lineColumn, lastToken: state.lastToken, top: false };
      return Object.assign([], { links: {} });
    };
    this.lexer = Object.assign<Lexer, Pick<Lexer, "blockTokens">>(Object.create(lexer), { blockTokens });
    const list = super.list(source);
    this.lexer = lexer;
    if (!list || !state.inBlockquote || depth >= MAX_DEPTH) return list;
    let known: boolean | undefined;
    const read = (): boolean => {
      if (!this.mayRead(item)) return true;
      const { below, listed, depth: asked } = this;
      const before = { ...state };
      Object.assign(this, { below: undefined, listed: true, depth: depth + 1 });
      Object.assign(state, start);
      const ends = this.endsInParagraph(lexer.blockTokens(item, []));
      Object.assign(this, { below, listed, depth: asked });
      Object.assign(state, before);
      return ends;
    };
    this.goesOn.set(list, () => (known ??= read()));
    return list;
  }

  private mayRead(text: string): boolean {
    const size = text.length + EACH_TEXT;
    if (size > this.left) return false;
    this.left -= size;
    return true;
  }

  /** Whether a line without a sign can continue the last of these blocks, also inside lists and quotes. */
  private endsInParagraph(tokens: Token[] = []): boolean {
    const last = tokens.findLast((token) => token.type !== "space" || token.raw.includes("\n"));
    if (!last || last.type === "space" || last.raw.endsWith("\n")) return false;
    if (last.type === "list") return this.goesOn.get(last)?.() ?? true;
    if (last.type === "blockquote") return this.endsInParagraph(last.tokens);
    return ["paragraph", "text", "def"].includes(last.type);
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    if (!QUOTE_LINE.test(source)) return undefined;
    const { below, depth } = this;
    const { state } = this.lexer;
    const { top, inBlockquote, lastToken } = state;
    const quote = new QuoteLines(source, below);
    const { lines } = quote;
    const inside: LineAt = (index) => {
      if (!quote.has(index)) return undefined;
      return quote.signed(index) ? expandTabs(lines[index]!).replace(/^ {0,3}> ?/, "") : lines[index];
    };
    const tokens: Token[] = [];
    let at = 0;
    state.inBlockquote = true;
    this.depth++;
    while (quote.has(at)) {
      // As marked reads a quote: the lines without `>`, then those with one, up to the next line without one.
      const chunk: string[] = [];
      for (; quote.has(at) && !quote.signed(at); at++) {
        const line = lines[at]!;
        if (chunk.length && this.rules.other.tableDelimiterRow.test(line)) break;
        chunk.push(chunk.length && UNDERLINE.test(line) ? `    ${line.trimStart()}` : line);
      }
      for (; quote.signed(at); at++) chunk.push(inside(at)!);
      const text = chunk.join("\n");
      if (!depth) this.left += text.length + EACH_TEXT;
      // Only a list around this quote asks how it ends.
      const asked = this.listed && depth < MAX_DEPTH && this.mayRead(text);
      if (!quote.has(at) && !asked) {
        tokens.push(UNREAD);
        break;
      }
      const next = at;
      this.below = depth < MAX_DEPTH ? (index) => inside(next + index) : undefined;
      state.top = true;
      state.lastToken = lastToken;
      this.lexer.blockTokens(text, tokens, true);
      if (!quote.has(at)) break;
      const index = tokens.findLastIndex(({ type }) => type !== "space");
      const last = tokens[index];
      if (last && ENDS_QUOTE.has(last.type)) break;
      if (last?.type === "blockquote") {
        const end = at + (this.below ? this.taken : Number.POSITIVE_INFINITY);
        while (at < end && quote.has(at)) at++;
        // marked leaves out an empty line at the very end.
        if (inside(at) === "" && !quote.has(at + 1)) at++;
      } else if (last?.type === "list") {
        if (!this.endsInParagraph([last])) break;
        const blank = tokens
          .splice(index)
          .slice(1)
          .map(({ raw }) => raw)
          .join("");
        state.top = top;
        state.lastToken = tokens.at(-1);
        const { list, taken } = this.continued(last.raw + blank, (index) => inside(next + index));
        tokens.push(list);
        at += taken;
      } else {
        // The next lines go on with this paragraph, and nobody reads its words.
        if (last?.type === "paragraph") last.raw = last.text = "x";
        continue;
      }
      if (!quote.signed(at)) break;
    }
    this.depth--;
    this.below = below;
    this.taken = quote.borrowed(at);
    Object.assign(state, { top, inBlockquote, lastToken });
    return { type: "blockquote", raw: lines.slice(0, at).join("\n"), tokens, text: "" };
  }

  /** The list with the text `above` again, with those of the lines `below` that continue it. */
  private continued(above: string, below: LineAt): { list: Tokens.List; taken: number } {
    // A list that ends within the lines read so far does not depend on the next ones.
    for (let size = 8; ; size *= 4) {
      const next: string[] = [];
      for (let line = below(0); line !== undefined && next.length < size; line = below(next.length)) {
        next.push(this.rules.other.tableDelimiterRow.test(line) ? line.trimStart() : line);
      }
      const list = this.list(`${above}\n${next.join("\n")}`)!;
      const taken = list.raw.slice(above.length).split("\n").length - 1;
      if (taken < next.length - 2 || next.length < size) return { list, taken };
    }
  }
}

/** Connects `tokenizer`, which `options` may have wrapped, to a lexer with the rules above. */
export const blockLexer = (tokenizer: Tokenizer, options: Lexer["options"] = { gfm: true }): Lexer => {
  const lexer = new Lexer({ ...options, tokenizer });
  const rules = withSigns(tokenizer.rules);
  tokenizer.rules = { ...rules, block: { ...rules.block, ...LINE_RULES } };
  return lexer;
};

export const createBlockTokenizer = (): Tokenizer => {
  const tokenizer = new BlockTokenizer();
  blockLexer(tokenizer);
  return tokenizer;
};
