import { Lexer, Marked, type MarkedExtension, Tokenizer, type TokenizerAndRendererExtension } from "marked";
import { NOTICE_CARD_CLASSES } from "../surfaces/notice-card-classes";
import { BlockTokenizer, blockLexer, createBlockTokenizer, PARAGRAPH_BY_LINE } from "./markdown-block-tokenizer";
import { type MarkdownInfoBlockMessages, resolveMarkdownInfoBlockMessages } from "./markdown-info-block-messages";
import { escapeHtml } from "./markdown-links";
import { markdownTokenizer, readQuote, withSigns } from "./markdown-signs";

/**
 * Markdown info blocks: one grammar and one look for every Markdown surface.
 *
 * ```markdown
 * > [!recipe] Pancakes
 * > Mix flour, milk, and eggs.
 * ```
 *
 * A quote whose first line starts with `[!word]` is a block, whatever the word
 * is, as far as the quote goes. The rest of that line is a plain-text title. A
 * word has up to 60 letters and digits of any language, spaces, `-`, and `_`,
 * and starts with a letter or a digit; letter case makes no difference. What
 * follows a `|` behind the word, and a `+` or `-` behind the brackets, neither
 * shows nor changes anything. Every other quote stays a quote.
 *
 * The older form knows five types and is read as before:
 *
 * ```markdown
 * :::warning Before deleting
 * Deleting an item cannot be undone.
 * :::
 * ```
 *
 * The opening line holds `:::`, a type in any letter case, and an optional
 * plain-text title. The block ends at a line holding only `:::`, indented no
 * deeper than the opener; code, lists, quotes, and HTML inside the body cannot
 * end it. A block that is never closed stays ordinary text.
 *
 * The body of both is ordinary Markdown.
 */

const TYPES = ["note", "info", "success", "warning", "danger"] as const;

const DANGER = [
  "danger",
  "M3 9.101v5.798c0 .53 .211 1.039 .586 1.415l4.1 4.1c.375 .375 .884 .586 1.415 .586h5.799c.53 0 1.039 -.211 1.414 -.586l4.1 -4.1c.375 -.375 .586 -.884 .586 -1.415v-5.798c0 -.53 -.211 -1.039 -.586 -1.415l-4.1 -4.1c-.375 -.375 -.884 -.586 -1.414 -.586l-5.799 0c-.53 0 -1.039 .211 -1.415 .586l-4.1 4.1c-.375 .375 -.586 .884 -.586 1.415",
  "M12 8v4",
  "M12 16h.01",
];

/**
 * Tone and icon of the words with a look of their own: the five types, and three that show their name when they have no
 * title. Tabler outline paths without the transparent canvas path. A test compares them with the icon font's package.
 */
const LOOKS = {
  note: ["neutral", "M13 20l7 -7", "M13 20v-6a1 1 0 0 1 1 -1h6v-7a2 2 0 0 0 -2 -2h-12a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h7"],
  info: ["info", "M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0", "M12 9h.01", "M11 12h1v4h1"],
  success: ["success", "M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0", "M9 12l2 2l4 -4"],
  warning: [
    "warning",
    "M12 9v4",
    "M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0",
    "M12 16h.01",
  ],
  danger: DANGER,
  tip: [
    "success",
    "M3 12h1m8 -9v1m8 8h1m-15.4 -6.4l.7 .7m12.1 -.7l-.7 .7",
    "M9 16a5 5 0 1 1 6 0a3.5 3.5 0 0 0 -1 3a2 2 0 0 1 -4 0a3.5 3.5 0 0 0 -1 -3",
    "M9.7 17l4.6 0",
  ],
  important: [
    "important",
    "M8 9h8",
    "M8 13h6",
    "M15 18h-2l-5 3v-3h-2a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v5.5",
    "M19 16v3",
    "M19 22v.01",
  ],
  caution: DANGER,
};

/** The look of every other word. */
const OTHER_LOOK = ["neutral", "M18 7v14l-6 -4l-6 4v-14a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4"];

export const MARKDOWN_CALLOUT_CLASSES = { root: "k2b-callout", icon: "k2b-callout__icon" } as const;

/** Fixed attributes for decorative callout icons, including hosts with their own sanitizer. */
export const MARKDOWN_CALLOUT_ICON_ATTRIBUTES = {
  class: MARKDOWN_CALLOUT_CLASSES.icon,
  "aria-hidden": "true",
  width: "20",
  height: "20",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "2",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
} as const;

export type MarkdownInfoBlockType = (typeof TYPES)[number];

export type MarkdownInfoBlock = {
  /** The type that `word` names; `note` for every other word. */
  type: MarkdownInfoBlockType;
  /** The word of a block in the form of a quote, as it is written. Pass it on to `renderMarkdownInfoBlock()`. */
  word?: string;
  /** Plain-text title from the opening line. */
  title?: string;
  /**
   * Raw Markdown of the body with `\n` line breaks, without the `>` of a quote. A line that had none may stand further
   * right, so that it stays text.
   */
  body: string;
  /** Source length through the last line of the block, or the whole source when the block is not closed. */
  length: number;
  closed: boolean;
};

export type MarkdownInfoBlockRenderInput = {
  type: MarkdownInfoBlockType;
  /** The word of a scanned block. It decides the look and the name; without one, `type` does. */
  word?: string;
  title?: string;
  /** Already rendered body HTML. The caller owns its sanitization. */
  bodyHtml: string;
  /** Locale for the screen-reader name of an untitled block. */
  locale?: string;
};

/** The five types, as a word names them in any letter case. */
const typeOf = (word: string) => TYPES.find((type) => type === word.toLowerCase());

const NAMES = TYPES.join("|");
const MARK = `:::(?:${NAMES})(?=[ \t\n]|$)`;
const OPENER = new RegExp(`^( {0,3}):::(${NAMES})(?:[ \t]+(.*?))?[ \t]*$`, "i");
const START = new RegExp(`^ {0,3}(?:${MARK}|>[ \t]*\\[!)`, "i");
const OPENERS = new RegExp(`(?<=^|\n) {0,3}${MARK}`, "gi");
const CLOSING = /^( {0,3}):::[ \t]*$/;
const FENCE = /^( *)(`{3,}(?=[^`]*$)|~{3,})(.*)$/;

/** Up to the first `]`, in composed letters (NFC). Marks belong to the letters of many languages. */
const QUOTE_WORD = /^\[!([\p{L}\p{Nd}][\p{L}\p{M}\p{Nd} _-]{0,59})(?:\|[^[]*)?$/u;

/** Word and title of a quote's first line without its `>`; undefined when the quote stays a quote. */
const quoteHead = (line: string): Pick<MarkdownInfoBlock, "type" | "word" | "title"> | undefined => {
  const [, inside = "", title] = /^ {0,3}(\[![^\]]*)\](?:[+-]?[ \t]+(.*)|[+-]?)$/.exec(line) ?? [];
  const word = QUOTE_WORD.exec(inside.normalize("NFC"))?.[1]?.trim();
  if (!word) return undefined;
  return { type: typeOf(word) ?? "note", word, title: title?.trim() || undefined };
};

type ContainerKind = "code" | "fences" | "list" | "blockquote" | "html";
type ContainerToken = NonNullable<ReturnType<Tokenizer[ContainerKind]>>;

const lineEnd = (source: string, from: number): number => {
  const end = source.indexOf("\n", from);
  return end < 0 ? source.length : end;
};

const closes = (line: string, indent: number): boolean => (CLOSING.exec(line)?.[1]!.length ?? 4) <= indent;

/** Column where a list item's text starts, as CommonMark counts it. */
const itemTextIndent = (raw: string): number => {
  const [, bullet = "", gap = " "] = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( {1,4}(?![ \n]))?/.exec(raw) ?? [];
  return bullet.length + gap.length;
};

/**
 * Offset of the block's closing line inside a list or quote, or -1. Lazy
 * paragraph lines may hold it; a list item's own fenced code cannot.
 */
const closingLineIn = (token: ContainerToken, indent: number): number => {
  if (token.type !== "list" && token.type !== "blockquote") return -1;
  const items = token.type === "list" ? token.items : [];
  let item = -1;
  let itemStart = 0;
  let itemEnd = 0;
  let text = 0;
  let fence = "";
  for (let from = 0; from < token.raw.length; ) {
    while (item + 1 < items.length && from >= itemEnd) {
      item++;
      itemStart = itemEnd;
      itemEnd += items[item]!.raw.length;
      text = itemTextIndent(items[item]!.raw);
      fence = "";
    }
    const end = lineEnd(token.raw, from);
    const line = token.raw.slice(from, end);
    // A line indented less than the item's text has left the item and its fence.
    const indented = line.search(/\S/);
    if (indented >= 0 && indented < text) fence = "";
    // The first line of an item carries its bullet where the text would be indented.
    const marker = items.length ? FENCE.exec(from === itemStart ? " ".repeat(text) + line.slice(text) : line) : null;
    if (fence) {
      if (marker?.[2]!.startsWith(fence) && !marker[3]!.trim()) fence = "";
    } else if (marker && marker[1]!.length >= text && marker[1]!.length <= text + 3) {
      fence = marker[2]!;
    } else if (closes(line, indent)) {
      return from;
    }
    from = end + 1;
  }
  return -1;
};

/** Whether `line` starts a block of its own after a paragraph line instead of continuing the paragraph, as marked decides. */
const interruptsParagraph = (line: string): boolean => Lexer.rules.block.gfm.paragraph.exec(`x\n${line}\n`)?.[0] === "x";

/** A line without `>` that could underline a heading or stand below the head of a table. */
const RULED = /\n {0,3}(?=[-=:|][-=:| \t]*(?:\n|$))/g;

/** The title, and below it only code or an empty list item, up to where such a line stands far right. */
const BODY_START = /^(.*\n(?:(?: {4,98}\S.*| {0,3}(?:[*+]|\d+[.)]) *)\n)*) {99}(?=[-=:|])/;

/**
 * The Markdown inside a quote. marked takes the signs off, but does not read the lines: it would put those of a quote
 * inside together differently. A line without `>` only goes on with the paragraph above it, so it stands far right.
 * Where the title is that paragraph, the body has none yet: there the line starts one and stands where it is written.
 */
const insideQuote = (raw: string, tokenizer: Tokenizer): string => {
  tokenizer.lexer.blockTokens = () => tokenizer.lexer.tokens;
  return readQuote(tokenizer, raw.replace(RULED, `\n${" ".repeat(99)}`))!.text.replace(BODY_START, "$1");
};

/**
 * Reads info blocks in one `\n`-separated source. The opening line reads like
 * a paragraph line, so the body continues it: only a block that may interrupt
 * a paragraph, such as a fence, a list, a quote, or block HTML, hides its
 * lines from the closing line. A scan's only state is its line and whether a
 * paragraph is open there, so a later scan that reaches a line an earlier one
 * passed ends the same way; `outcomes` remembers that, which keeps reading
 * many openers of one document linear.
 */
const infoBlockReader = (source: string, createTokenizer = markdownTokenizer) => {
  const outcomes = new Map<number, number>();
  let tokenizer: Tokenizer | undefined;
  // One tokenizer per document: its lexer queues inline work that nothing drains.
  const blocks = (): Tokenizer => (tokenizer ??= createTokenizer());

  /** Code, lists, quotes, and HTML whose lines belong to the body even when one of them reads `:::`. */
  const container = (offset: number, line: string, paragraph: boolean): ContainerToken | undefined => {
    const kind: ContainerKind | undefined = /^(?: {4}| {0,3}\t)/.test(line)
      ? "code"
      : /^ {0,3}(?:`{3,}|~{3,})/.test(line)
        ? "fences"
        : /^ {0,3}(?:[-+*][ \t]|\d{1,9}[.)][ \t])/.test(line)
          ? "list"
          : /^ {0,3}>/.test(line)
            ? "blockquote"
            : /^ {0,3}</.test(line)
              ? "html"
              : undefined;
    if (!kind || (paragraph && !interruptsParagraph(line))) return undefined;
    return blocks()[kind](source.slice(offset));
  };

  /** Offset of the closing line for a body that starts at `start`, or -1 when the block never closes. */
  const closingLine = (start: number, indent: number): number => {
    const passed: number[] = [];
    let offset = start;
    let paragraph = true;
    let result = -1;
    while (offset < source.length) {
      const key = offset * 8 + indent * 2 + (paragraph ? 1 : 0);
      const known = outcomes.get(key);
      if (known !== undefined) {
        result = known;
        break;
      }
      passed.push(key);
      const end = lineEnd(source, offset);
      const line = source.slice(offset, end);
      if (closes(line, indent)) {
        result = offset;
        break;
      }
      const token = container(offset, line, paragraph);
      if (token) {
        const closing = closingLineIn(token, indent);
        const length = closing < 0 ? token.raw.length : closing;
        if (length > 0) {
          offset += length;
          paragraph = false;
          continue;
        }
      }
      // A blank line ends a paragraph; any other line continues or starts one.
      paragraph = line.trim() !== "";
      offset = end + 1;
    }
    for (const key of passed) outcomes.set(key, result);
    return result;
  };

  /** marked alone decides how far the quote goes and what a tab behind `>` means. */
  const quoteBlock = (offset: number): MarkdownInfoBlock | null => {
    const quote = blocks().blockquote(source.slice(offset));
    if (!quote) return null;
    const text = insideQuote(quote.raw, createTokenizer());
    const end = lineEnd(text, 0);
    const head = quoteHead(text.slice(0, end));
    if (!head) return null;
    const length = Math.min(quote.raw.length + 1, source.length - offset);
    return { ...head, body: text.slice(end + 1), length, closed: true };
  };

  return (offset: number): MarkdownInfoBlock | null => {
    const firstEnd = lineEnd(source, offset);
    const line = source.slice(offset, firstEnd);
    const opener = OPENER.exec(line);
    if (!opener) return START.test(line) ? quoteBlock(offset) : null;
    const indent = opener[1]!.length;
    const type = opener[2]!.toLowerCase() as MarkdownInfoBlockType;
    const title = opener[3]?.trim() || undefined;
    const bodyStart = firstEnd + 1;
    const closing = closingLine(bodyStart, indent);
    const closed = closing >= 0;
    const bodyEnd = closed ? closing : source.length;
    const body = source.slice(bodyStart, bodyEnd);
    const length = Math.min(lineEnd(source, bodyEnd) + 1, source.length) - offset;
    return { type, title, body: closed ? body.replace(/\n$/, "") : body, length, closed };
  };
};

/** Moves `offset` on by `count` characters of the text in which each `\r\n` of `source` is one line break. */
const advance = (source: string, offset: number, count: number): number => {
  for (let index = 0; index < count; index++) offset += source[offset] === "\r" && source[offset + 1] === "\n" ? 2 : 1;
  return offset;
};

/**
 * Reads the info block that starts `source`. Returns `null` when the first
 * line does not open one. Applications with their own Markdown pipeline use
 * this to recognize exactly the blocks `MarkdownView` renders. Any line
 * endings are accepted; `length` counts `source` as given.
 */
export const scanMarkdownInfoBlock = (source: string): MarkdownInfoBlock | null => {
  const normalized = source.replace(/\r\n?/g, "\n");
  const block = infoBlockReader(normalized)(0);
  return !block || normalized.length === source.length ? block : { ...block, length: advance(source, 0, block.length) };
};

const renderBlock = (input: Omit<MarkdownInfoBlockRenderInput, "locale">, messages: MarkdownInfoBlockMessages): string => {
  const word = input.word ?? input.type;
  const name = word.toLowerCase();
  const known = Object.hasOwn(LOOKS, name) ? (name as keyof typeof LOOKS) : undefined;
  const label = known ? messages[known] : word.replace(/^./u, (first) => first.toUpperCase());
  const title = input.title || (typeOf(word) ? "" : label);
  const heading = title
    ? `<p class="${NOTICE_CARD_CLASSES.title}">${escapeHtml(title)}</p>`
    : `<span class="k2b-sr-only">${escapeHtml(label)}: </span>`;
  const [tone, ...paths] = known ? LOOKS[known] : OTHER_LOOK;
  const icon = `<svg ${Object.entries(MARKDOWN_CALLOUT_ICON_ATTRIBUTES)
    .map(([name, value]) => `${name}="${value}"`)
    .join(" ")}>${paths.map((d) => `<path d="${d}"></path>`).join("")}</svg>`;
  return `<aside class="${NOTICE_CARD_CLASSES.root} ${MARKDOWN_CALLOUT_CLASSES.root}" data-tone="${tone}" role="note">${icon}${heading}<div class="${NOTICE_CARD_CLASSES.body}">${input.bodyHtml}</div></aside>`;
};

/**
 * Renders a callout on a tinted surface without a border. The decorative icon
 * and title use the tone colour; body text stays neutral. A title is the
 * visible heading and names the block. Without one, a word other than the five
 * types is the heading, and screen readers hear the localized name of a type.
 */
export const renderMarkdownInfoBlock = (input: MarkdownInfoBlockRenderInput): string =>
  renderBlock(input, resolveMarkdownInfoBlockMessages(input.locale));

/**
 * What one `marked` lexer run knows about its document: the rule for its
 * paragraphs, the opening lines, the blocks read so far, the length of the
 * last top-level source, which only gets shorter, and the end of the last
 * top-level paragraph `start` measured. The openers are those of the `:::` form; a quote ends a
 * paragraph by itself.
 */
type DocumentState = {
  source: string;
  rule: RegExp;
  read: (offset: number) => MarkdownInfoBlock | null;
  openers: number[];
  blocks: Map<number, MarkdownInfoBlock | null>;
  top: number;
  paragraphEnd: number;
};

const documents = new WeakMap<object, DocumentState>();

const openDocument = (lexer: Lexer, source: string, rule: RegExp, createTokenizer?: () => Tokenizer): DocumentState => {
  const document: DocumentState = {
    source,
    rule,
    read: infoBlockReader(source, createTokenizer),
    openers: Array.from(source.matchAll(OPENERS), (opener) => opener.index),
    blocks: new Map(),
    top: source.length,
    paragraphEnd: 0,
  };
  documents.set(lexer, document);
  return document;
};

/** The closed block that starts at `offset`, read once per document. */
const closedBlockAt = (document: DocumentState, offset: number): MarkdownInfoBlock | null => {
  let block = document.blocks.get(offset);
  if (block === undefined) {
    const read = document.read(offset);
    block = read?.closed ? read : null;
    document.blocks.set(offset, block);
  }
  return block;
};

/** Index of the first of the ascending `offsets` at or after `from`. */
const firstAtOrAfter = (offsets: readonly number[], from: number): number => {
  let low = 0;
  let high = offsets.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (offsets[middle]! < from) low = middle + 1;
    else high = middle;
  }
  return low;
};

/**
 * Distance to the first closed block inside the paragraph that would start at
 * the last top-level source. Openers further away cannot end that paragraph,
 * and a paragraph that starts inside the last measured one ends where it ends.
 */
const nextBlockStart = (document: DocumentState): number | undefined => {
  const position = document.source.length - document.top;
  if (position >= document.paragraphEnd) {
    document.paragraphEnd = position + (document.rule.exec(document.source.slice(position))?.[0].length ?? 0);
  }
  for (let index = firstAtOrAfter(document.openers, position + 1); index < document.openers.length; index++) {
    const offset = document.openers[index]!;
    if (offset >= document.paragraphEnd) return undefined;
    if (closedBlockAt(document, offset)) return offset - position;
  }
  return undefined;
};

/** The line below the text of a heading. */
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;

/** The source in which no heading with an underline starts before the last `rest` characters. */
const withoutUnderline = new WeakMap<object, { source: string; rest: number }>();

/** Whether marked has to look for a heading with an underline at the start of `source`. */
const mayBeUnderlined = (lexer: Lexer, source: string): boolean => {
  const known = withoutUnderline.get(lexer);
  if (known && source.length > known.rest && known.source.endsWith(source)) return false;
  const { lheading } = Lexer.rules.block.gfm;
  let start = lineEnd(source, 0) + 1;
  while (start < source.length) {
    const end = lineEnd(source, start);
    const line = source.slice(start, end);
    if (UNDERLINE.test(line)) return true;
    // A line that starts a block of its own ends the text above it.
    if (!lheading.test(`x\n${line}\n=`)) break;
    start = end + 1;
  }
  withoutUnderline.set(lexer, { source, rest: source.length - start });
  return false;
};

/** Without `messages` the extension only finds the blocks and leaves their bodies unread. */
const createExtension = (messages?: MarkdownInfoBlockMessages): MarkedExtension => {
  const extension: TokenizerAndRendererExtension = {
    name: "markdownInfoBlock",
    level: "block",
    // marked ends a top-level paragraph where `start` points. Only a block
    // that closes renders, so `start` points at the first one inside the
    // paragraph; a split anywhere else would only make marked lex the rest of
    // the document again.
    start(source) {
      const document = documents.get(this.lexer);
      // marked asks right after the tokenizer below ran at the same top-level position.
      if (!document || source.length + 1 !== document.top) return undefined;
      const next = nextBlockStart(document);
      return next && next - 1;
    },
    tokenizer(source, tokens) {
      let document = documents.get(this.lexer);
      if (tokens !== this.lexer.tokens) {
        // Nested sources are rewritten text, not the rest of the document.
        if (document) document.top = -1;
        return undefined;
      }
      // The first top-level call sees the whole document; later ones see what is left of it.
      document ??= openDocument(this.lexer, source, this.lexer.options.tokenizer!.rules.block.paragraph);
      document.top = source.length;
      if (!START.test(source)) return undefined;
      const from = document.source.length - source.length;
      const block = closedBlockAt(document, from);
      if (!block) return undefined;
      return {
        type: "markdownInfoBlock",
        raw: source.slice(0, block.length),
        block: { ...block, from },
        tokens: messages ? this.lexer.blockTokens(block.body, []) : [],
      };
    },
    renderer(token) {
      const block = token.block as MarkdownInfoBlock;
      // Nobody draws what the finder read, so `messages` are here.
      return renderBlock({ ...block, bodyHtml: this.parser.parse(token.tokens ?? []) }, messages!);
    },
  };
  return {
    extensions: [extension],
    tokenizer: {
      // marked asks for blank lines before it asks for a list.
      space() {
        this.rules = withSigns(this.rules);
        return false;
      },
      // The finder reads quotes its own way.
      blockquote(source) {
        return messages ? readQuote(this, source) : false;
      },
      // A setext heading's text is a paragraph, so it ends before a block as
      // well; marked does not clip it at `start` itself.
      lheading(source) {
        const document = documents.get(this.lexer);
        const next = document && source.length === document.top ? nextBlockStart(document) : undefined;
        const text = source.slice(0, next);
        return mayBeUnderlined(this.lexer, text) ? Tokenizer.prototype.lheading.call(this, text) : undefined;
      },
      // With a rule of our own for addresses, marked looks for one before it takes a `_` for text, so `_info@example.org`
      // stays whole. The rule itself is marked's.
      url: () => false,
    },
  };
};

const extensions = new WeakMap<MarkdownInfoBlockMessages, MarkedExtension>();

/**
 * `marked` extension for info blocks at the top level of a document. Blocks
 * inside lists, quotes, or another block stay ordinary text. The body goes
 * through the host's own Markdown renderer, so its escaping and link rules
 * apply unchanged. Locales that share a UI message catalog get the same
 * extension, so a host may cache one `marked` instance per extension.
 */
export const markdownInfoBlocks = (options: { locale?: string } = {}): MarkedExtension => {
  const messages = resolveMarkdownInfoBlockMessages(options.locale);
  const extension = extensions.get(messages) ?? createExtension(messages);
  extensions.set(messages, extension);
  return extension;
};

/** The tokenizer that reads line by line, also for a heading with an underline. */
const lineTokenizer = (): Tokenizer => {
  const tokenizer = createBlockTokenizer();
  const { lheading } = tokenizer;
  tokenizer.lheading = (source) => (mayBeUnderlined(tokenizer.lexer, source) ? lheading.call(tokenizer, source) : undefined);
  return tokenizer;
};

/**
 * Where the info blocks of a whole document start, as `MarkdownView` draws
 * them, with what `scanMarkdownInfoBlock` says about each. A quote is a block
 * only at the top level, which its own line cannot tell. Any line endings are
 * accepted; `from` and `length` count `source` as given.
 */
export const findMarkdownInfoBlocks = (source: string): (MarkdownInfoBlock & { from: number })[] => {
  const normalized = source.replace(/\r\n?/g, "\n");
  if (!/^ {0,3}(?::::|>[ \t]*\[!)/m.test(normalized)) return [];
  const marked = new Marked({ gfm: true });
  marked.defaults.tokenizer = new BlockTokenizer();
  marked.use(createExtension());
  const lexer = blockLexer(marked.defaults.tokenizer, marked.defaults);
  // The finder reads line by line; the views leave that to marked, which draws the same text for them anyway.
  openDocument(lexer, normalized, PARAGRAPH_BY_LINE, lineTokenizer);
  // The blocks alone: nothing drains the inline work.
  lexer.blockTokens(normalized, lexer.tokens);
  const found = lexer.tokens.flatMap((token) =>
    token.type === "markdownInfoBlock" ? [token.block as MarkdownInfoBlock & { from: number }] : [],
  );
  if (normalized.length === source.length) return found;
  let given = 0;
  let read = 0;
  return found.map((block) => {
    given = advance(source, given, block.from - read);
    read = block.from;
    return { ...block, from: given, length: advance(source, given, block.length) - given };
  });
};
