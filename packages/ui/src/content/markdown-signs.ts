import { Lexer, Tokenizer, type Tokens } from "marked";

/** Where a horizontal rule at the end of `line` may start. */
const ruleStart = (line: string): number => {
  let start = line.trimEnd().length;
  const last = line.charAt(start - 1);
  if (/[-*_]/.test(last)) while ([last, " ", "\t"].includes(line.charAt(start - 1))) start--;
  return start;
};

/** The signs that start a line: the first one, and those behind it up to `limit`. */
class Signs extends RegExp {
  private known = "";
  private size = 0;
  constructor(
    private readonly sign: RegExp,
    private readonly limit = (line: string): number => line.length,
  ) {
    super("");
  }
  private end(line: string): number {
    const { sign } = this;
    const gone = this.known.length - line.length;
    // A line that lost its first signs has the others at the same place.
    if (gone < this.size && /^[-+*>\d]/.test(line) && this.known.endsWith(line)) return this.size - gone;
    sign.lastIndex = 0;
    if (!sign.test(line)) return 0;
    let end = sign.lastIndex;
    const limit = this.limit(line);
    while (sign.test(line) && sign.lastIndex <= limit) end = sign.lastIndex;
    this.known = line;
    this.size = end;
    return end;
  }
  override exec(line: string): RegExpExecArray | null {
    const end = this.end(line);
    return end ? Object.assign([line.slice(0, end)] as [string], { index: 0, input: line }) : null;
  }
  /** marked only takes the signs away. */
  override [Symbol.replace](line: string): string {
    return line.slice(this.end(line));
  }
}

/** Reads with `rule` only a line that ends like a horizontal rule. */
class HorizontalRule extends RegExp {
  constructor(private readonly rule: RegExp) {
    super("");
  }
  override exec(source: string): RegExpExecArray | null {
    const end = source.indexOf("\n");
    const last = (end < 0 ? source : source.slice(0, end)).trimEnd().at(-1);
    return last && "-*_".includes(last) ? this.rule.exec(source) : null;
  }
}

const nestedBlockMarker = new Signs(/ {0,3}(?:(?:[*+-]|\d{1,9}[.)])(?: |$)|> ?)/y, ruleStart);
const nestedContainerMarkers = new Signs(/ {0,3}(?:(?:[*+-]|\d{1,9}[.)])[ \t]+|>[ \t]?)/y);
const horizontalRules = new Map<RegExp, RegExp>();
const horizontalRule = (rule: RegExp): RegExp => {
  const own = horizontalRules.get(rule) ?? new HorizontalRule(rule);
  horizontalRules.set(rule, own);
  return own;
};

/** The signs that start a line of a quote, and fenced code right behind them up to its end. Five spaces before a sign are code. */
const SIGNS_AND_CODE =
  /^( {0,3}>(?:[> \t]|(?<! {5})(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*)(?:(`{3,}(?=[^`\n]*$)|~{3,})[^]*?(?:\n[> \t]*\2|(?![^])))?/gm;

const expandTabs = (signs: string): string => {
  let text = "";
  for (const char of signs) text += char === "\t" ? " ".repeat(4 - (text.length % 4)) : char;
  return text;
};

/** marked's quote. A tab among the signs of its lines goes on to the next tab stop; marked alone reads no list behind some. */
export const readQuote = (tokenizer: Tokenizer, source: string): Tokens.Blockquote | undefined => {
  const { inBlockquote, top } = tokenizer.lexer.state;
  const written = top && !inBlockquote && tokenizer.rules.block.blockquote.exec(source)?.[0];
  if (!written || !written.includes("\t")) return Tokenizer.prototype.blockquote.call(tokenizer, source);
  const text = written.replace(SIGNS_AND_CODE, (found, signs) => {
    const code = found.slice(signs.length);
    return expandTabs(signs) + (signs.includes("\t") ? code.replace(/^[> \t]+/gm, expandTabs) : code);
  });
  const quote = Tokenizer.prototype.blockquote.call(tokenizer, text);
  if (quote) quote.raw = written.split("\n", quote.raw.split("\n").length).join("\n");
  return quote;
};

/** Our own rule for the signs of lists and quotes reads the same text as the one in the new version. */
export const withSigns = (rules: Tokenizer["rules"]): Tokenizer["rules"] => {
  const { block, other } = rules;
  if (other.nestedBlockMarker === nestedBlockMarker) return rules;
  const hrRegex = (indent: number): RegExp => horizontalRule(other.hrRegex(indent));
  return {
    ...rules,
    block: { ...block, hr: horizontalRule(block.hr) },
    other: { ...other, nestedBlockMarker, nestedContainerMarkers, hrRegex },
  };
};

/**
 * marked's tokenizer with that rule, ready to read blocks. A renderer without info blocks gives each `Marked` one of its
 * own with `setOptions()`; the constructor and `use()` leave the rules out.
 */
export const markdownTokenizer = (): Tokenizer => {
  const tokenizer = new Tokenizer();
  let { rules } = tokenizer;
  // marked sets the rules anew for every text.
  Object.defineProperty(tokenizer, "rules", {
    get: () => rules,
    set: (next: Tokenizer["rules"]) => {
      rules = withSigns(next);
    },
  });
  tokenizer.blockquote = (source) => readQuote(tokenizer, source);
  new Lexer({ gfm: true, tokenizer });
  return tokenizer;
};
