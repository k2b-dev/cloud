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

/** Length of the quote that starts `source`, and whether a line without `>` belongs to it. */
const quoteExtent = (source: string): { length: number; lazy: boolean } => {
  let length = 0;
  let lazy = false;
  let paragraph = false;
  while (length < source.length) {
    const end = lineEnd(source, length);
    const sign = /^ {0,3}>/.exec(source.slice(length, Math.min(length + 4, end)));
    // Only spaces and tabs leave a line empty in Markdown; a no-break space is a word.
    if (sign) paragraph = /[^ \t]/.test(source.slice(length + sign[0].length, end));
    else if (paragraph && Lexer.rules.block.gfm.blockquote.exec(`> x\n${source.slice(length, end + 1)}`)![0].length > 4) lazy = true;
    else break;
    length = Math.min(end + 1, source.length);
  }
  return { length, lazy };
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
  blockquote: new LineRule((source) => [source.slice(0, quoteExtent(source).length)]),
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

/**
 * marked's tokenizer for finding out where the blocks of a GFM document start and end, not for rendering them: it has the
 * same blocks and reads them line by line. What a list or a quote holds stays unread, unless a line without `>`
 * follows in a quote, because only the last block above that line tells whether it belongs to the quote.
 */
export class BlockTokenizer extends Tokenizer {
  private depth = 0;

  override list(source: string): Tokens.List | undefined {
    const lexer = this.lexer;
    this.lexer = unread;
    const list = super.list(source);
    this.lexer = lexer;
    return list;
  }

  override blockquote(source: string): Tokens.Blockquote | undefined {
    const { length, lazy } = quoteExtent(source);
    if (!length) return undefined;
    const lines = source.slice(0, length).replace(/\n+$/, "").split("\n");
    const texts: string[] = [];
    const tokens: Token[] = [];
    let at = 0;
    while (at < lines.length) {
      // As marked reads a quote: the lines without `>`, then those with one, up to the next line without one.
      const start = at;
      while (lazy && at < lines.length && !QUOTE_LINE.test(lines[at]!)) at++;
      while (at < lines.length && (!lazy || QUOTE_LINE.test(lines[at]!))) at++;
      let text = this.withoutSigns(lines.slice(start, at).join("\n"));
      texts.push(text);
      if (at === lines.length) break;
      const { top } = this.lexer.state;
      this.lexer.state.top = true;
      this.lexer.blockTokens(text, tokens, true);
      this.lexer.state.top = top;
      const last = tokens.at(-1);
      if (last && ENDS_QUOTE.has(last.type)) break;
      if (last?.type === "blockquote") {
        const { token, taken } = this.continued(last as Tokens.Blockquote, lines, at);
        tokens[tokens.length - 1] = token;
        // marked puts the longer quote in place of as many characters as the shorter one has, which may be more than `text`.
        texts.pop();
        while (text.length < last.text.length && texts.length) text = `${texts.pop()}\n${text}`;
        texts.push(text.slice(0, Math.max(0, text.length - last.text.length)) + token.text);
        at += taken;
        if (at < lines.length && !QUOTE_LINE.test(lines[at]!)) break;
      } else if (last?.type === "list") {
        const { token, taken } = this.continued(last as Tokens.List, lines, at);
        tokens[tokens.length - 1] = token;
        if (taken) texts.push(lines.slice(at, at + taken).join("\n"));
        at += taken;
      } else if (last?.type === "paragraph") {
        // The next lines go on with this paragraph, and nobody reads its words.
        last.raw = last.text = "x";
      }
    }
    return { type: "blockquote", raw: lines.slice(0, at).join("\n"), tokens, text: texts.join("\n") };
  }

  private withoutSigns(text: string): string {
    const { blockquoteMarkerWhitespace, blockquoteSetextReplace, blockquoteSetextReplace2 } = this.rules.other;
    return text
      .replace(blockquoteMarkerWhitespace, (_, marker: string, whitespace: string) => marker + expandTabs(whitespace, marker.length))
      .replace(blockquoteSetextReplace, "\n    $1")
      .replace(blockquoteSetextReplace2, "");
  }

  /** The `block` at the end of a quote again, with those of the `lines` from `at` on that continue it. */
  private continued<Block extends Tokens.Blockquote | Tokens.List>(block: Block, lines: string[], at: number) {
    if (this.depth === MAX_DEPTH) return { token: block, taken: lines.length - at };
    const quote = block.type === "blockquote";
    // A block that ends within the lines read so far does not depend on the next ones.
    for (let size = 8; ; size *= 2) {
      const next = lines.slice(at, at + size);
      const rest = next.join("\n");
      const source = `${block.raw}\n${quote ? rest.replace(this.rules.other.blockquoteSetextReplace2, "") : rest}`;
      this.depth++;
      const token = (quote ? this.blockquote(source) : this.list(source)) as Block;
      this.depth--;
      const lineCount = (text: string) => (text ? text.split("\n").length : 0);
      // An empty line below a quote counts as taken, one below a list does not.
      const taken = quote
        ? Math.max(0, next.length - lineCount(source.slice(token.raw.length).replace(/^\n/, "")))
        : lineCount(source.slice(block.raw.length + 1, token.raw.length));
      if (taken < next.length - 2 || at + size >= lines.length) return { token, taken };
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
