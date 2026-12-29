import {
  decodePDFRawStream,
  PDFArray,
  PDFBool,
  type PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNull,
  PDFNumber,
  type PDFObject,
  PDFObjectStreamParser,
  PDFParser,
  PDFRawStream,
  PDFRef,
  PDFString,
} from "@cantoo/pdf-lib";
import type { PdfErrorCode } from "./contracts";
import { Roles } from "./roles";

/** Ends the work with a named error. `document` is set when it is about another file than the one that the work is at. */
export class Refusal extends Error {
  document?: number;
  constructor(
    readonly code: PdfErrorCode,
    message: string,
  ) {
    super(message);
  }
}
const damaged = (message: string) => new Refusal("DAMAGED", message);

/**
 * Lets other work run between steps and stops the work when the signal says so. It also counts the work of the whole call. Every
 * look at a value counts, also when it is the same value again, so a small file cannot be a lot of work, whatever repeats in it.
 */
export class Pace {
  private since = performance.now();
  private steps = 0;
  private atPause = 0;
  /** What the files of the call cost. Several files share their limits, so many small ones cannot be more work than a large one. */
  readonly cost = new Cost();
  readonly contentCost = new ContentCost();
  constructor(private readonly signal?: AbortSignal) {
    this.check();
  }
  private check() {
    if (this.signal?.aborted) throw new Refusal("ABORTED", "The work was cancelled.");
  }
  /** True when the current step took long enough. Then the caller awaits `pause()`. */
  get due() {
    return performance.now() - this.since > 8;
  }
  async pause() {
    this.check();
    await new Promise((resolve) => setTimeout(resolve));
    this.check();
    this.since = performance.now();
    this.atPause = this.steps;
  }
  /** Counts work. Nothing can stop a step before its next pause, so a single step has a limit of its own. */
  spend(steps: number, most: number) {
    this.steps += steps;
    if (this.steps > most || this.steps - this.atPause > MAX_AT_ONCE)
      throw new Refusal("TOO_LARGE", "The file repeats its parts too often.");
  }
}

/** Waits for work of the library. It knows no signal, so a cancelled call stops waiting for it. */
export const cancellable = async <T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> => {
  if (!signal) return work;
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new Refusal("ABORTED", "The work was cancelled."));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
};

export const name = (text: string) => PDFName.of(text);
export const isText = (value: unknown): value is PDFString | PDFHexString => value instanceof PDFString || value instanceof PDFHexString;

export type Key = PDFName | PDFString | PDFHexString;

const UTF8 = new TextDecoder("utf-8", { fatal: true });
/** Gives each byte a letter of its own. */
const LATIN1 = new TextDecoder("latin1");
/** What an escape character starts, up to the next one: a mark of the language. It is no part of the text. */
const ESCAPED = /\x1b[^\x1b]*(?:\x1b|$)/g;
const isUtf16 = (bytes: Uint8Array) => (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe);
const decoded = (value: PDFString | PDFHexString): string => {
  const bytes = value.asBytes();
  let text: string | undefined;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    try {
      text = UTF8.decode(bytes);
    } catch {
      // Readers then take the bytes one by one.
    }
  if (text === undefined) {
    text = value.decodeText();
    // Three bytes have no letter in the old encoding, and the library shows one sign for all of them. Names in plain UTF-8
    // hold such bytes, and readers keep them apart.
    if (!isUtf16(bytes)) text = text.replace(/\ufffd/g, (_, at: number) => String.fromCharCode(bytes[at]!));
  }
  return text;
};
/** The only way here to read a text, so that the same name in different encodings means the same. */
export const textOf = (value: PDFString | PDFHexString): string => decoded(value).replace(ESCAPED, "");
/** The text has bytes that nobody sees. Written anew from what it shows, it would lose them. */
export const hidesBytes = (value: PDFString | PDFHexString): boolean => {
  const [bytes, text] = [value.asBytes(), decoded(value)];
  if (text.includes("\x1b") || text.includes("\ufffd")) return true;
  // Here the library takes away what an escape character starts.
  const low = bytes[0] === 0xfe ? 1 : 0;
  return isUtf16(bytes) && (bytes.length % 2 === 1 || bytes.some((byte, at) => byte === 0x1b && at % 2 === low && bytes[at ^ 1] === 0));
};

/**
 * The values of a list of names, the first one for each name. The bytes decide. A text in another encoding finds its name
 * only if no name has its bytes, because some programs write a name and its use in different ways.
 */
export class ByName<T> {
  private readonly bytes = new Map<string, T>();
  private readonly texts = new Map<string, T>();
  constructor(private readonly source: Source) {}
  /** Gives the value that the name has already, if there is one. */
  add(key: Key, value: T): T | undefined {
    const bytes = this.source.bytes(key);
    const known = this.bytes.get(bytes);
    if (known !== undefined) return known;
    this.bytes.set(bytes, value);
    const text = this.source.shown(key);
    if (!this.texts.has(text)) this.texts.set(text, value);
    return undefined;
  }
  get(key: Key): T | undefined {
    return this.bytes.get(this.source.bytes(key)) ?? this.texts.get(this.source.shown(key));
  }
}

const MIB = 1024 * 1024;
/**
 * What reading the files of one call may cost. Everything that a file holds or unpacks to is counted here, at the lowest place that reads
 * it. The limits grow with the size of the files, so a small file can never be as much work as a large one.
 */
class Cost {
  /** Unpacked size of all packed objects and cross-reference tables of a file. */
  private static readonly UNPACKED = { start: 16 * MIB, each: 32, most: 128 * MIB };
  /** Values, names, and rows of the cross-reference tables. Each takes about 100 bytes of memory. */
  private static readonly PARTS = { start: 1_000_000, each: 4 };
  /** How often a parser may go over the same bytes. Comments and the look at what follows are read more than once. */
  private static readonly TIMES = 8;
  private unpacked = 0;
  private parts = 0;
  private passed = 0;
  private size = 0;
  /** Results that were made so far, and what the last one got. */
  results = 0;
  growth = 0;
  /** Another file of the same call. */
  enter(size: number) {
    this.size += size;
  }
  /** Bytes of the files and of what it unpacked to so far. */
  get bytes() {
    return this.size + this.unpacked;
  }
  /** What the file may still unpack to. */
  get left() {
    const { start, each, most } = Cost.UNPACKED;
    return Math.min(most, start + each * this.size) - this.unpacked;
  }
  unpack(size: number) {
    this.unpacked += size;
  }
  count(parts: number) {
    this.parts += parts;
    if (this.parts > Cost.PARTS.start + Cost.PARTS.each * this.size) throw new Refusal("TOO_LARGE", "The file holds too many parts.");
  }
  pass(bytes: number) {
    this.passed += bytes;
    if (this.passed > MIB + Cost.TIMES * this.bytes)
      throw new Refusal("TOO_LARGE", "Parts of the file overlap, so they would be read too often.");
  }
}
/**
 * What the content of pages may unpack to. It is read only when pages are left out, to find out which pictures and fonts the other
 * ones use. A plan or a map can have many MiB on one page, and each stream is read once, whatever number of parts it is in.
 */
class ContentCost {
  private unpacked = 0;
  size = 0;
  get left() {
    return Math.min(512 * MIB, 64 * MIB + 64 * this.size) - this.unpacked;
  }
  unpack(size: number) {
    this.unpacked += size;
  }
}
/** Different names in one stream. */
const MAX_NAMES = 1_000_000;
/** A name as the bytes that it stands for, one letter for each. */
export const plainName = (text: string) =>
  text.replace(/#([0-9a-f]{2})/gi, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)));
/** What a content stream names. `start` and `end` touch the streams beside it, and some readers join them. */
export type Content = { names: ReadonlySet<string>; start: string; end?: string };
/** Every name in the bytes. It takes too many rather than too few: names in texts and pictures count as well. */
const readNames = async (data: Uint8Array, pace: Pace): Promise<Content> => {
  const names = new Set<string>();
  const word = (at: number) => {
    let text = "";
    while (at < data.length && REGULAR[data[at]!] === 1) text += String.fromCharCode(data[at++]!);
    return text;
  };
  let end: string | undefined;
  let count = 0;
  for (let at = data.indexOf(SLASH); at >= 0; at = data.indexOf(SLASH, at + 1)) {
    const text = word(at + 1);
    names.add(plainName(text));
    if (names.size > MAX_NAMES) throw new Refusal("TOO_LARGE", "The content of a page has too many names.");
    at += text.length;
    if (at + 1 === data.length) end = text;
    if (++count % 4096 === 0 && pace.due) await pace.pause();
  }
  return { names, start: word(0), end };
};
/** Parts of one object. It is read without a pause. Four letters of a long word or text count as one part. */
const MAX_OBJECT = 1_000_000;
/**
 * Values that one call looks at. A small file can repeat them. Each part of a file may look at the shared lists once more. More than
 * `part` would let a small file with thousands of pages copy a long list for minutes.
 */
const STEPS = { start: 3_000_000, each: 8, part: 20_000 };
/** Values between two pauses. This takes about a second. */
const MAX_AT_ONCE = 10_000_000;
/** Letters and values that a result may have on top of twice the size of its file. Links can share one long text. */
const MAX_GROWTH = 32 * MIB;
/** Places of the page tree that one page may have. Each of them would copy or list everything that hangs on the page. */
const MAX_REPEATS = 100;
const PIECE = 256 * 1024;
const SLASH = 47;
const isSpace = (byte: number | undefined) => byte === 0 || byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32;
const isDigit = (byte: number | undefined) => byte !== undefined && byte >= 48 && byte <= 57;
const DELIMITERS = new Set([..."()<>[]{}/%"].map((char) => char.charCodeAt(0)));

const REGULAR = Uint8Array.from({ length: 256 }, (_, byte) => (isSpace(byte) || DELIMITERS.has(byte) ? 0 : 1));

type Bytes = {
  done(): boolean;
  peek(): number;
  peekAt(offset: number): number;
  next(): number;
  offset(): number;
  moveTo(offset: number): void;
  slice(from: number, to: number): Uint8Array;
};
const KEYWORDS = new Map<string, PDFObject>([
  ["true", PDFBool.True],
  ["false", PDFBool.False],
  ["null", PDFNull],
]);
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const END = "endobj";

/** Reads single values for both parsers below, and counts what they cost. */
class Reader {
  private from: number;
  private object = 0;
  private end = Number.POSITIVE_INFINITY;
  constructor(
    private readonly bytes: Bytes,
    private readonly cost: Cost,
  ) {
    // A parser jumps back when it only looked at what follows, and it jumps to each object. So the way between two jumps is
    // all that it reads, also where the library does it. Only the content of a stream is jumped over.
    this.from = bytes.offset();
    const moveTo = bytes.moveTo.bind(bytes);
    bytes.moveTo = (offset) => {
      cost.pass(Math.max(0, bytes.offset() - this.from));
      this.from = offset;
      moveTo(offset);
    };
    const done = bytes.done.bind(bytes);
    bytes.done = () => done() || bytes.offset() >= this.end;
    // Nothing stands at the end, as at the end of all bytes. Otherwise a comment there would be skipped again and again.
    bytes.peek = () => bytes.peekAt(bytes.offset() < this.end ? bytes.offset() : Number.POSITIVE_INFINITY);
  }
  /** Reads something that must end before `end`. A number or a word stops there, also if nothing stands in between. */
  until<T>(end: number, read: () => T): T {
    this.end = end;
    try {
      const value = read();
      if (this.bytes.offset() > end) throw damaged("A value of the file runs into the next one.");
      return value;
    } finally {
      this.end = Number.POSITIVE_INFINITY;
    }
  }
  /** Reads one object. It can need the length of a stream in the middle, which is an object of its own. */
  one<T>(read: () => T): T {
    const outer = this.object;
    this.object = 0;
    try {
      return read();
    } finally {
      this.object = outer;
    }
  }
  count(parts: number) {
    this.object += parts;
    if (this.object > MAX_OBJECT) throw new Refusal("TOO_LARGE", "A list, a text or another value of the file is too long.");
    this.cost.count(parts);
  }
  /** The letters from `from` to here. The library adds up one letter after the other, which takes 60 times the memory. */
  private letters(from: number): string {
    const to = this.bytes.offset();
    let text = "";
    if (to - from < 32) {
      for (let at = from; at < to; at++) text += String.fromCharCode(this.bytes.peekAt(at));
      return text;
    }
    this.count((to - from) >> 2);
    for (let at = from; at < to; at += 8192) text += String.fromCharCode(...this.bytes.slice(at, Math.min(to, at + 8192)));
    return text;
  }
  word(): string {
    const from = this.bytes.offset();
    while (!this.bytes.done() && REGULAR[this.bytes.peek()] === 1) this.bytes.next();
    return this.letters(from);
  }
  /**
   * A number, a reference or a keyword. The library stops at the first character that does not fit and goes on from there,
   * so `500 R56` would become a reference and a number. Readers see something else there, so the file is refused.
   */
  simple(skipSpace: () => void): PDFObject {
    const { bytes } = this;
    /** Some programs write no space in front of the end mark of an object. */
    const token = () => {
      const word = this.word();
      if (word.length === END.length || !word.endsWith(END)) return word;
      bytes.moveTo(bytes.offset() - END.length);
      return word.slice(0, -END.length);
    };
    const word = token();
    const keyword = KEYWORDS.get(word);
    if (keyword) return keyword;
    if (!NUMBER.test(word)) throw damaged("A number or a word is damaged.");
    const after = bytes.offset();
    if (isDigit(word.charCodeAt(0)) && !word.includes(".")) {
      skipSpace();
      if (!bytes.done() && isDigit(bytes.peek())) {
        const generation = token();
        skipSpace();
        if (!bytes.done() && bytes.peek() === 82) {
          if (token() !== "R" || !/^\d+$/.test(generation)) throw damaged("A reference is damaged.");
          if (Number(word) === 0) throw damaged("A reference has the number 0.");
          return PDFRef.of(Number(word), Number(generation));
        }
      }
    }
    bytes.moveTo(after);
    const number = PDFNumber.of(Number(word));
    // Some readers take `12.` and `12` for different things, so it is written as it was.
    if (number.toString() !== word) Reflect.set(number, "stringValue", word);
    return number;
  }
  /** The library decodes `#` in a name twice, so `/F#2341` would no longer fit the page content that uses it. */
  name(): PDFName {
    if (this.bytes.next() !== SLASH) throw damaged("A name is damaged.");
    this.count(1);
    return PDFName.of(this.word().replace(/#[0-9a-f]{2}/gi, (code) => code.toUpperCase()));
  }
  /** A text in brackets. It can hold further pairs of brackets, and a backslash takes the meaning from the next letter. */
  text(): PDFString {
    const from = this.bytes.offset() + 1;
    let open = 0;
    while (!this.bytes.done()) {
      const byte = this.bytes.next();
      if (byte === 92) this.bytes.next();
      else if (byte === 40) open++;
      else if (byte === 41 && --open === 0) return PDFString.of(this.letters(from).slice(0, -1));
    }
    throw damaged("A text does not end.");
  }
  /** The library takes everything up to the next `>`, so a dictionary that lost a bracket would become a text. */
  hex(): PDFHexString {
    this.bytes.next();
    const from = this.bytes.offset();
    while (!this.bytes.done() && this.bytes.peek() !== 62) this.bytes.next();
    const text = this.letters(from);
    if (this.bytes.next() !== 62 || !/^[0-9a-f\s\0]*$/i.test(text)) throw damaged("A text is damaged.");
    return PDFHexString.of(text);
  }
}

const ascii = (word: string) => [...word].map((char) => char.charCodeAt(0));
const STREAM = ascii("stream");
const ENDSTREAM = ascii("endstream");
const ENDOBJ = ascii("endobj");

class FileParser extends PDFParser {
  private readonly reader: Reader;
  constructor(
    private readonly input: Uint8Array,
    cost: Cost,
    private readonly lengthOf: (value: PDFObject | undefined) => number,
  ) {
    super(input, Number.POSITIVE_INFINITY, true);
    this.reader = new Reader(this.bytes, cost);
  }
  get objects(): PDFContext {
    return this.context;
  }
  valueAt(offset: number): PDFObject {
    this.bytes.moveTo(offset);
    return this.reader.one(() => this.parseObject());
  }
  /** The object at `offset`, or undefined when another object or none starts there. */
  objectAt(offset: number, number?: number): { number: number; generation: number; value: PDFObject } | undefined {
    return this.reader.one(() => this.readObject(offset, number));
  }
  /** The words an object starts with, such as `12 0 obj`. */
  private readStart(): { number: number; generation: number } | undefined {
    this.skipWhitespaceAndComments();
    if (!isDigit(this.bytes.peek())) return undefined;
    const number = this.parseRawInt();
    this.skipWhitespaceAndComments();
    if (!isDigit(this.bytes.peek())) return undefined;
    const generation = this.parseRawInt();
    this.skipWhitespaceAndComments();
    return this.reader.word() === "obj" ? { number, generation } : undefined;
  }
  private readObject(offset: number, number?: number) {
    this.bytes.moveTo(offset);
    const start = this.readStart();
    if (!start || (number !== undefined && start.number !== number)) return undefined;
    this.skipWhitespaceAndComments();
    // An object without a value counts as missing, as readers do it.
    const empty = this.matchKeyword(ENDOBJ);
    const value = empty ? PDFNull : this.parseObject();
    this.checkEnd(start.number, empty);
    return { ...start, value };
  }
  override parseObject(): PDFObject {
    this.skipWhitespaceAndComments();
    this.reader.count(1);
    if (REGULAR[this.bytes.peek()] === 1) return this.reader.simple(() => this.skipWhitespaceAndComments());
    return super.parseObject();
  }
  protected override parseName() {
    return this.reader.name();
  }
  protected override parseString() {
    return this.reader.text();
  }
  protected override parseHexString() {
    return this.reader.hex();
  }
  /**
   * Behind an object stands its end mark and then the next object or table. Some programs forget the mark. Anything else
   * belongs to a value that was read too short, or to an object that lost its beginning. Without the mark a digit is not
   * enough: in `<< /Length 5 >> 8tream` it is a damaged word of this object.
   */
  private checkEnd(number: number, ended: boolean) {
    const end = this.bytes.offset();
    const table = () => {
      this.skipWhitespaceAndComments();
      return this.bytes.done() || ["xref", "trailer", "startxref"].some((word) => this.matchKeyword(ascii(word)));
    };
    if (!ended && (table() || this.readStart())) return;
    this.bytes.moveTo(end);
    this.skipWhitespaceAndComments();
    if (!ended && !this.matchKeyword(ENDOBJ)) throw damaged(`Object ${number} does not end where its value ends.`);
    if (!table() && !isDigit(this.bytes.peek())) throw damaged(`Something unknown stands behind object ${number}.`);
  }
  /** Takes the length from the file. The library searches for "endstream" when the length is another object. */
  protected override parseDictOrStream(): PDFDict | PDFRawStream {
    const dict = this.parseDict();
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(STREAM)) return dict;
    let start = this.bytes.offset();
    while (this.bytes.peekAt(start) === 32) start++;
    if (![10, 13].includes(this.bytes.peekAt(start)!)) throw damaged("A stream does not start on a new line.");
    if (this.bytes.peekAt(start) === 13) start++;
    if (this.bytes.peekAt(start) === 10) start++;
    const end = start + this.lengthOf(dict.get(name("Length")));
    this.bytes.moveTo(end);
    this.skipWhitespace();
    if (!this.matchKeyword(ENDSTREAM)) throw damaged("A stream does not end where its length says.");
    return PDFRawStream.of(dict, this.input.subarray(start, end));
  }
}

class PackedParser extends PDFObjectStreamParser {
  private readonly offsets = new Map<number, number>();
  /** Where the object behind each one starts. They can stand in any order. */
  private readonly ends = new Map<number, number>();
  private readonly reader: Reader;
  constructor(
    stream: PDFRawStream,
    private readonly first: number,
    count: number,
    cost: Cost,
  ) {
    super(stream);
    this.reader = new Reader(this.bytes, cost);
    const starts = new Set<number>();
    this.reader.until(first, () => {
      for (let i = 0; i < count; i++) {
        cost.count(1);
        this.skipWhitespaceAndComments();
        const number = this.parseRawInt();
        this.skipWhitespaceAndComments();
        const offset = this.parseRawInt();
        this.offsets.set(number, offset);
        starts.add(offset);
      }
    });
    const sorted = [...starts].sort((a, b) => a - b);
    for (const [index, start] of sorted.entries()) this.ends.set(start, first + (sorted[index + 1] ?? Number.POSITIVE_INFINITY));
  }
  read(number: number): PDFObject {
    const offset = this.offsets.get(number);
    if (offset === undefined) throw damaged(`Object ${number} is missing.`);
    this.bytes.moveTo(this.first + offset);
    return this.reader.until(this.ends.get(offset)!, () => this.reader.one(() => this.parseObject()));
  }
  override parseObject(): PDFObject {
    this.skipWhitespaceAndComments();
    this.reader.count(1);
    if (REGULAR[this.bytes.peek()] === 1) return this.reader.simple(() => this.skipWhitespaceAndComments());
    return super.parseObject();
  }
  protected override parseName() {
    return this.reader.name();
  }
  protected override parseString() {
    return this.reader.text();
  }
  protected override parseHexString() {
    return this.reader.hex();
  }
}

/** Undoes the row filters of PNG, which most programs use for the cross-reference table. The library ignores them. */
const unfilter = (data: Uint8Array, columns: number) => {
  const rows = Math.floor(data.length / (columns + 1));
  const out = new Uint8Array(rows * columns);
  for (let row = 0; row < rows; row++) {
    const filter = data[row * (columns + 1)]!;
    if (filter > 4) throw damaged("Unknown filter in the cross-reference table.");
    for (let i = 0; i < columns; i++) {
      const at = row * columns + i;
      const left = i > 0 ? out[at - 1]! : 0;
      const up = row > 0 ? out[at - columns]! : 0;
      const corner = i > 0 && row > 0 ? out[at - columns - 1]! : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - corner;
        const [a, b, c] = [Math.abs(estimate - left), Math.abs(estimate - up), Math.abs(estimate - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = data[row * (columns + 1) + 1 + i]! + guess;
    }
  }
  return out;
};

const isCount = (value: PDFObject | undefined) =>
  value instanceof PDFNumber && Number.isSafeInteger(value.asNumber()) && value.asNumber() >= 0;
const isCounts = (value: PDFObject | undefined) => value instanceof PDFArray && value.asArray().every(isCount);
/** What a trailer or a cross-reference stream may say about the file. */
const TRAILER: [key: string, fits: (value: PDFObject) => boolean][] = [
  ["Size", isCount],
  ["Prev", isCount],
  ["XRefStm", isCount],
  ["Root", (value) => value instanceof PDFRef],
  ["Info", (value) => value instanceof PDFRef || value instanceof PDFDict || value === PDFNull],
  ["Encrypt", (value) => value instanceof PDFRef || value instanceof PDFDict],
  ["W", (value) => isCounts(value) && (value as PDFArray).size() >= 3],
  ["Index", (value) => isCounts(value) && (value as PDFArray).size() % 2 === 0],
];
/** With a wrong value here, a part of the file or its protection would be missed without a word. */
const checkTrailer = (trailer: PDFDict) => {
  for (const [key, fits] of TRAILER) {
    const value = trailer.get(name(key), true);
    if (value && !fits(value)) throw damaged(`The trailer has a wrong value for ${key}.`);
  }
  // The key of a protected file depends on it. In other files it only tells files apart, and some programs write a number.
  const id = trailer.get(name("ID"));
  if (trailer.has(name("Encrypt")) && id && !(id instanceof PDFRef) && !(id instanceof PDFArray && id.asArray().every(isText)))
    throw damaged("The trailer has a wrong value for ID.");
  return trailer;
};

const joined = (parts: readonly Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
type Attempt<T> = { value: T } | { error: unknown };
const attempt = <T>(run: () => T): Attempt<T> => {
  try {
    return { value: run() };
  } catch (error) {
    return { error };
  }
};
type Entry = { kind: "free" } | { kind: "plain"; offset: number; generation: number } | { kind: "packed"; stream: number };

/** What a list or a dictionary holds. Only for a caller that looks at each object once: nothing counts it. */
export const partsOf = (value: PDFObject | undefined): PDFObject[] =>
  value instanceof PDFDict ? value.values() : value instanceof PDFArray ? value.asArray() : [];
/** Calls `visit` for each dictionary and each reference that is written inside `value`. */
export const eachPart = (value: PDFObject | undefined, visit: (part: PDFDict | PDFRef) => void) => {
  const open = value ? [value] : [];
  for (let next = open.pop(); next; next = open.pop()) {
    const part = next instanceof PDFRawStream ? next.dict : next;
    if (part instanceof PDFRef || part instanceof PDFDict) visit(part);
    for (const item of partsOf(part)) open.push(item);
  }
};

/**
 * Reads something from a file once, although many steps ask for it. The further arguments are the same for every call with
 * one file.
 */
export const perSource = <Rest extends unknown[], T>(read: (source: Source, ...rest: Rest) => T) => {
  const known = new WeakMap<Source, { value: T }>();
  return (source: Source, ...rest: Rest): T => {
    const entry = known.get(source) ?? { value: read(source, ...rest) };
    known.set(source, entry);
    return entry.value;
  };
};

export type SourcePage = {
  ref: PDFRef;
  dict: PDFDict;
  /** Values that the page takes from the levels above it. */
  inherited: Map<PDFName, PDFObject>;
  /** The lists of pictures and fonts of all levels above it. The standard reads only the nearest one. */
  lists: readonly PDFObject[];
};
/** The kinds of values that the standard asks for. */
type Kinds = { array: PDFArray; dictionary: PDFDict; number: PDFNumber; name: PDFName };
const IS_KIND: { [Kind in keyof Kinds]: (value: PDFObject) => value is Kinds[Kind] } = {
  array: (value) => value instanceof PDFArray,
  dictionary: (value) => value instanceof PDFDict,
  number: (value) => value instanceof PDFNumber,
  name: (value) => value instanceof PDFName,
};
const isEmpty = (value: PDFObject) => (value instanceof PDFArray || value instanceof PDFDict) && partsOf(value).length === 0;

const EF = name("EF");
const TYPE = name("Type");
const PARENT = name("Parent");
const RESOURCES = name("Resources");
const BOXES = ["MediaBox", "CropBox"].map(name);
const INHERITED = ["Resources", "MediaBox", "CropBox", "Rotate"].map(name);
/** Entries with the name of an attached file. */
const FILE_NAMES = ["F", "UF", "DOS", "Mac", "Unix"].map(name);

/** Unpacks a stream step by step, so that the caller can pause in between. */
type Unpack = (stream: PDFRawStream, cost: { readonly left: number; unpack(size: number): void }) => Generator<undefined, Uint8Array>;

/** One file, read on demand. Everything that is reached and does not fit ends with `DAMAGED`. */
export class Source {
  readonly trailer: PDFDict;
  readonly catalog: PDFDict;
  readonly version: readonly [major: number, minor: number];
  /** The file packs its objects, so the result does too. */
  readonly packed: boolean;
  private readonly lookup: (ref: PDFRef) => PDFObject | undefined;
  readonly refs: () => Iterable<PDFRef>;
  /** Objects that hold the description of an attached file. */
  readonly carriers: PDFRef[] = [];
  /** What each object of the file is. */
  readonly roles = new Roles((value) => this.peekValue(value));
  /** Descriptions of attached files. */
  private readonly described = new Set<PDFDict>();
  /** The content of attached files, also of those that nothing describes. */
  readonly embedded = new Set<PDFRef>();
  /** All levels of the page tree. */
  readonly levels = new Set<PDFDict>();
  private readonly trees = new Map<PDFDict, readonly [key: PDFObject, value: PDFObject][]>();
  /** Lists of page content that are fine. Pages can share one. */
  private readonly contents = new Set<PDFObject>();
  private readonly texts = new Map<PDFObject, string>();
  private readonly raw = new Map<PDFObject, string>();
  private readonly pace: Pace;
  private readonly cost: Cost;
  private readonly unpack: Unpack;
  private readonly named = new Map<PDFDict, Content>();

  private constructor(parts: {
    trailer: PDFDict;
    version: [number, number];
    packed: boolean;
    lookup: (ref: PDFRef) => PDFObject | undefined;
    refs: () => Iterable<PDFRef>;
    unpack: Unpack;
    pace: Pace;
  }) {
    this.pace = parts.pace;
    this.cost = parts.pace.cost;
    this.unpack = parts.unpack;
    this.pace.contentCost.size = this.cost.bytes;
    this.trailer = parts.trailer;
    this.packed = parts.packed;
    this.lookup = parts.lookup;
    this.refs = parts.refs;
    const catalog = this.dict(this.trailer.get(name("Root")));
    if (!catalog || this.get(catalog.get(name("Type"))) !== name("Catalog")) throw damaged("The file has no catalog.");
    this.catalog = catalog;
    const later = /^\/(\d)\.(\d)$/.exec(String(this.get(catalog.get(name("Version"))) ?? ""));
    const [major, minor] = parts.version;
    this.version =
      later && Number(later[1]) * 10 + Number(later[2]) > major * 10 + minor ? [Number(later[1]), Number(later[2])] : [major, minor];
  }

  /** A protected file has `unlock` instead, which gives the source if the file opens without a password. */
  static async read(
    input: Uint8Array,
    pace: Pace,
  ): Promise<{ source: Source } | { source?: undefined; unlock: (signal?: AbortSignal) => Promise<Source | undefined> }> {
    // A plain view: `slice` of a Node buffer would not copy.
    const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    const text = (from: number, to: number) => new TextDecoder("latin1").decode(bytes.subarray(Math.max(0, from), to));
    const header = /%PDF-(\d)\.(\d)/.exec(text(0, 1024));
    if (!header) throw damaged("The file is no PDF.");
    const tail = text(bytes.length - 2048, bytes.length);
    const found = [...tail.matchAll(/startxref\s+(\d+)/g)].at(-1);
    // Objects behind the last end mark belong to a newer state of the file that was cut off.
    if (!found || /\d\s+obj\b/.test(tail.slice(found.index))) throw damaged("The end of the file is missing.");

    const entries = new Map<number, Entry>();
    /** What was read, also when it failed. Otherwise a damaged object would be read again for each place that names it. */
    const cache = new Map<number, Attempt<PDFObject>>();
    const loading = new Set<number>();
    const packs = new Map<number, Attempt<PackedParser>>();
    let shift = 0;
    let packed = false;
    const { cost } = pace;
    cost.enter(bytes.length);
    let decrypted: PDFContext | undefined;

    const openPack = (number: number): PackedParser => {
      const stream = lookup(PDFRef.of(number));
      if (!(stream instanceof PDFRawStream)) throw damaged(`Object ${number} is missing.`);
      const numeric = (key: string) => {
        const value = stream.dict.get(name(key));
        const direct = value instanceof PDFRef ? lookup(value) : value;
        if (!(direct instanceof PDFNumber)) throw damaged("A group of objects is damaged.");
        return direct.asNumber();
      };
      const plain = PDFRawStream.of(PDFDict.withContext(parser.objects), decode(stream));
      plain.dict.set(name("First"), PDFNumber.of(numeric("First")));
      plain.dict.set(name("N"), PDFNumber.of(numeric("N")));
      return new PackedParser(plain, numeric("First"), numeric("N"), cost);
    };
    const load = (number: number, entry: Exclude<Entry, { kind: "free" }>): PDFObject => {
      if (entry.kind === "plain") {
        if (decrypted) {
          const value = decrypted.lookup(PDFRef.of(number, entry.generation));
          if (!value || value instanceof PDFInvalidObject) throw damaged(`Object ${number} is missing.`);
          return value;
        }
        const object = parser.objectAt(entry.offset + shift, number);
        if (object?.generation !== entry.generation) throw damaged(`Object ${number} is missing.`);
        return object.value;
      }
      let pack = packs.get(entry.stream);
      if (!pack) {
        // A pack that cannot be read stays so. Without this it would be unpacked again for each object in it.
        pack = attempt(() => openPack(entry.stream));
        packs.set(entry.stream, pack);
      }
      if ("error" in pack) throw pack.error;
      return pack.value.read(number);
    };
    let written: Set<number> | undefined;
    /** Numbers of all objects that stand in the file, whether a table lists them or not. */
    const findWritten = () => {
      const numbers = new Set<number>();
      const back = (at: number, fits: (byte: number | undefined) => boolean) => {
        while (at > 0 && fits(bytes[at - 1])) at--;
        return at;
      };
      // From each `obj` back to its two numbers. So no part of the file is read more than twice, whatever it holds.
      for (let at = bytes.indexOf(111); at >= 0; at = bytes.indexOf(111, at + 1)) {
        if (bytes[at + 1] !== 98 || bytes[at + 2] !== 106 || REGULAR[bytes[at + 3] ?? 0] === 1) continue;
        const generation = back(at, isSpace);
        const middle = back(generation, isDigit);
        const end = back(middle, isSpace);
        const start = back(end, isDigit);
        if (generation < at && middle < generation && end < middle && start < end) numbers.add(Number(text(start, end)));
      }
      return numbers;
    };
    const lookup = (ref: PDFRef): PDFObject | undefined => {
      const entry = entries.get(ref.objectNumber);
      if (!entry) {
        // No table knows it, so readers show nothing in its place. If the file has it, a table is damaged or was lost.
        written ??= findWritten();
        if (written.has(ref.objectNumber)) throw damaged(`No table lists object ${ref.objectNumber}.`);
        return undefined;
      }
      if (entry.kind === "free") return undefined;
      if ((entry.kind === "plain" ? entry.generation : 0) !== ref.generationNumber)
        throw damaged(`Object ${ref.objectNumber} has another generation.`);
      let known = cache.get(ref.objectNumber);
      if (!known) {
        if (loading.has(ref.objectNumber)) throw damaged(`Object ${ref.objectNumber} needs itself.`);
        loading.add(ref.objectNumber);
        known = attempt(() => load(ref.objectNumber, entry));
        loading.delete(ref.objectNumber);
        cache.set(ref.objectNumber, known);
      }
      if ("error" in known) throw known.error;
      return known.value;
    };
    const direct = (value: PDFObject | undefined) => (value instanceof PDFRef ? lookup(value) : value);
    /** Whatever the file packs is read with this, because the library itself has no limit. */
    const unpack: Unpack = function* (stream, cost) {
      const list = (key: string) => {
        const value = direct(stream.dict.get(name(key)));
        // Many streams can share one list. Real files name one or two filters.
        if (value instanceof PDFArray && value.size() > 32) throw damaged("A stream has too many filters.");
        return value instanceof PDFArray ? value.asArray().map(direct) : [value];
      };
      const settings = list("DecodeParms");
      let data = stream.contents;
      for (const [index, filter] of list("Filter").entries()) {
        if (!filter || filter === PDFNull) continue;
        const own = settings[index];
        const one = PDFRawStream.of(PDFDict.withContext(parser.objects), data);
        one.dict.set(name("Filter"), filter);
        if (own instanceof PDFDict) one.dict.set(name("DecodeParms"), own);
        let unpacker: ReturnType<typeof decodePDFRawStream>;
        try {
          unpacker = decodePDFRawStream(one);
        } catch {
          throw new Refusal("UNSUPPORTED", "The file is packed in an unknown way.");
        }
        // Each step of a chain of filters counts, and also what comes out before an error.
        const limit = cost.left;
        let asked = 0;
        const tooLarge = () => new Refusal("TOO_LARGE", "The file unpacks to more than it may.");
        // The library checks no size inside a packed block, and one block can hold any number of bytes.
        const grow: unknown = Reflect.get(unpacker, "ensureBuffer");
        if (typeof grow === "function")
          Reflect.set(unpacker, "ensureBuffer", (size: number): unknown => {
            if (size > limit + PIECE) throw tooLarge();
            asked = size;
            return grow.call(unpacker, size);
          });
        // Piece by piece: asking for the largest size at once would reserve that much memory.
        let size = 0;
        try {
          for (let piece = unpacker.getBytes(PIECE); piece.length > 0; piece = unpacker.getBytes(PIECE)) {
            size += piece.length;
            if (size > limit) throw tooLarge();
            yield;
          }
        } catch (error) {
          cost.unpack(Math.max(0, asked - PIECE));
          throw error;
        }
        cost.unpack(size);
        unpacker.reset();
        data = size === 0 ? new Uint8Array() : new Uint8Array(unpacker.getBytes(size));
        if (!(own instanceof PDFDict)) continue;
        const setting = (key: string, fallback: number) => {
          const value = direct(own.get(name(key)));
          return value instanceof PDFNumber ? value.asNumber() : fallback;
        };
        const predictor = setting("Predictor", 1);
        if (predictor === 1) continue;
        if (predictor === 2) throw new Refusal("UNSUPPORTED", "The file is packed in an unknown way.");
        if (predictor < 10 || setting("Colors", 1) !== 1 || setting("BitsPerComponent", 8) !== 8)
          throw damaged("Unknown filter in the file.");
        data = unfilter(data, setting("Columns", 1));
      }
      return data;
    };
    /** Unpacks a part that describes the file itself, in one go. */
    const decode = (stream: PDFRawStream): Uint8Array => {
      const work = unpack(stream, cost);
      let step = work.next();
      while (!step.done) step = work.next();
      return step.value;
    };
    const parser = new FileParser(bytes, cost, (value) => {
      const length = value instanceof PDFRef ? lookup(value) : value;
      if (!(length instanceof PDFNumber) || length.asNumber() < 0) throw damaged("A stream has no length.");
      return length.asNumber();
    });
    // `lengthOf` may read another object in the middle of one. The position is restored by `parseDictOrStream`.

    const add = (number: number, entry: Entry) => {
      cost.count(1);
      if (!entries.has(number)) entries.set(number, entry);
    };
    const skip = (at: number) => {
      const from = at;
      while (isSpace(bytes[at])) at++;
      cost.pass(at - from);
      return at;
    };
    const integer = (at: number): [value: number, next: number] => {
      let value = 0;
      const from = at;
      while (isDigit(bytes[at])) value = value * 10 + bytes[at++]! - 48;
      if (at === from) throw damaged("The cross-reference table is damaged.");
      cost.pass(at - from);
      return [value, at];
    };
    const hiddenSeen = new Set<number>();
    const isTable = (at: number) => bytes[at] === 120 && text(at, at + 4) === "xref";
    const readTable = (at: number): PDFDict => {
      const rows: [number, Entry][] = [];
      at = skip(at + 4);
      while (isDigit(bytes[at])) {
        let first: number;
        let count: number;
        [first, at] = integer(at);
        [count, at] = integer(skip(at));
        for (let i = 0; i < count; i++) {
          let offset: number;
          let generation: number;
          [offset, at] = integer(skip(at));
          [generation, at] = integer(skip(at));
          at = skip(at);
          const kind = bytes[at++];
          if (kind !== 110 && kind !== 102) throw damaged("The cross-reference table is damaged.");
          // Some programs count from 1 although the first entry is the one for object 0.
          if (i === 0 && first === 1 && kind === 102 && generation === 65535) first = 0;
          rows.push([first + i, kind === 110 && offset > 0 ? { kind: "plain", offset, generation } : { kind: "free" }]);
        }
        at = skip(at);
      }
      if (text(at, at + 7) !== "trailer") throw damaged("The file has no trailer.");
      const trailer = parser.valueAt(at + 7);
      if (!(trailer instanceof PDFDict)) throw damaged("The file has no trailer.");
      checkTrailer(trailer);
      // The first entry of an object counts, so the order is this table, its hidden stream, and then the older tables. When a
      // program changes such a file, it often names the old stream again, and only this table knows what changed.
      for (const [number, entry] of rows) add(number, entry);
      // A file for old and new programs hides its packed objects: an older table calls them free, this stream has them.
      const hidden = trailer.get(name("XRefStm"));
      if (hidden instanceof PDFNumber && !hiddenSeen.has(hidden.asNumber())) {
        hiddenSeen.add(hidden.asNumber());
        readStream(skip(hidden.asNumber() + shift));
      }
      return trailer;
    };
    const readStream = (at: number): PDFDict => {
      const stream = parser.objectAt(at)?.value;
      if (!(stream instanceof PDFRawStream) || stream.dict.get(name("Type")) !== name("XRef"))
        throw damaged("The cross-reference table is missing.");
      checkTrailer(stream.dict);
      packed = true;
      const numbers = (key: string) => {
        const list = stream.dict.get(name(key));
        return list instanceof PDFArray ? list.asArray().map((value) => (value instanceof PDFNumber ? value.asNumber() : 0)) : undefined;
      };
      const [type = 0, second = 0, third = 0] = numbers("W") ?? [];
      const width = type + second + third;
      const size = stream.dict.get(name("Size"));
      if (!(size instanceof PDFNumber)) throw damaged("The cross-reference table has no size.");
      const index = numbers("Index") ?? [0, size.asNumber()];
      const data = decode(stream);
      let position = 0;
      const field = (length: number, fallback: number) => {
        if (length === 0) return fallback;
        let value = 0;
        for (let i = 0; i < length; i++) value = value * 256 + data[position++]!;
        return value;
      };
      for (let pair = 0; pair + 1 < index.length; pair += 2)
        for (let i = 0; i < index[pair + 1]!; i++) {
          if (width === 0 || position + width > data.length) throw damaged("The cross-reference table is cut off.");
          const kind = field(type, 1);
          const a = field(second, 0);
          const b = field(third, 0);
          add(
            index[pair]! + i,
            kind === 1 && a > 0
              ? { kind: "plain", offset: a, generation: b }
              : kind === 2
                ? { kind: "packed", stream: a }
                : { kind: "free" },
          );
        }
      if (data.length - position >= width) throw damaged("The cross-reference table is longer than it says.");
      return stream.dict;
    };

    const visited = new Set<number>();
    let trailer: PDFDict | undefined;
    const pending = [Number(found[1])];
    const inside = (at: number) => at < bytes.length && (isTable(skip(at)) || isDigit(bytes[skip(at)]));
    // Bytes in front of the header: some programs count from the header, some from the start.
    if (
      header.index > 0 &&
      inside(pending[0]! + header.index) &&
      (isTable(skip(pending[0]! + header.index)) || !isTable(skip(pending[0]!)))
    )
      shift = header.index;
    for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
      if (visited.has(next)) continue;
      visited.add(next);
      const at = skip(next + shift);
      const section = isTable(at) ? readTable(at) : readStream(at);
      trailer ??= section;
      const previous = section.get(name("Prev"));
      if (previous instanceof PDFNumber) pending.push(previous.asNumber());
      if (pace.due) await pace.pause();
    }
    if (!trailer) throw damaged("The file has no trailer.");
    const refs = function* () {
      for (const [number, entry] of entries)
        if (entry.kind !== "free") yield PDFRef.of(number, entry.kind === "plain" ? entry.generation : 0);
    };
    const parts = {
      trailer,
      packed,
      lookup,
      refs,
      unpack,
      pace,
      version: [Number(header[1]), Number(header[2])] as [number, number],
    };
    if (!trailer.get(name("Encrypt"))) return { source: new Source(parts) };
    const unlock = async (signal?: AbortSignal) => {
      // The library decrypts, but its parser knows no limits: it unpacks everything and goes over the same bytes again and
      // again. So it gets a new file with the objects that were read here, each with its length, and packed groups without
      // their type. `decode` with its limit unpacks them.
      if (!(direct(parts.trailer.get(name("Encrypt"))) instanceof PDFDict)) throw damaged("The file does not say how it is protected.");
      const copy: Uint8Array[] = [];
      const write = (part: string | Uint8Array) =>
        copy.push(typeof part === "string" ? Uint8Array.from(part, (char) => char.charCodeAt(0)) : part);
      write("%PDF-1.7\n");
      for (const [number, entry] of entries) {
        if (entry.kind !== "plain") continue;
        const ref = PDFRef.of(number, entry.generation);
        const read = attempt(() => lookup(ref));
        if ("error" in read) {
          if (read.error instanceof Refusal && read.error.code === "TOO_LARGE") throw read.error;
          continue;
        }
        write(`${number} ${entry.generation} obj\n`);
        if (read.value instanceof PDFRawStream) {
          const { dict, contents } = read.value;
          const plain = PDFDict.fromMapWithContext(new Map(dict.entries()), parser.objects);
          plain.set(name("Length"), PDFNumber.of(contents.length));
          if (["/ObjStm", "/XRef"].includes(String(plain.get(name("Type"))))) plain.delete(name("Type"));
          for (const part of [`${plain}\nstream\n`, contents, "\nendstream"]) write(part);
        } else write(String(read.value));
        write("\nendobj\n");
        if (pace.due) await pace.pause();
      }
      const end = ["Root", "Encrypt", "ID"].map((key) => `/${key} ${parts.trailer.get(name(key)) ?? "[<> <>]"}`);
      write(`trailer\n<< ${end.join(" ")} >>\nstartxref\n0\n%%EOF\n`);
      try {
        const options = { password: "", updateMetadata: false, preserveXFA: true };
        decrypted = (await cancellable(signal, PDFDocument.load(joined(copy), options))).context;
      } catch (error) {
        if (error instanceof Refusal) throw error;
        if (/password/i.test(String(error))) return undefined;
        // For example a certificate instead of a password. The file itself is healthy.
        if (/crypt/i.test(String(error))) throw new Refusal("UNSUPPORTED", "The file is protected in an unknown way.");
        throw error;
      }
      cache.clear();
      packs.clear();
      return new Source(parts);
    };
    return { unlock };
  }

  /**
   * Reads all objects ahead, with pauses. The steps after it look at many objects at once and only find them here. An
   * object that nothing uses may be damaged, so an error counts when something needs the object.
   */
  async load(pace: Pace) {
    const withFile: [PDFRef, PDFDict][] = [];
    for (const ref of this.refs()) {
      const value = this.peek(ref);
      const top = value instanceof PDFRawStream ? undefined : value;
      eachPart(value, (part) => {
        if (!(part instanceof PDFDict)) return;
        if (part.has(EF)) withFile.push([ref, part]);
        this.roles.look(part, part === top ? ref : undefined);
      });
      if (value instanceof PDFRawStream && this.peekValue(value.dict.get(TYPE)) === name("EmbeddedFile")) this.embedded.add(ref);
      if (pace.due) await pace.pause();
    }
    await this.roles.find(this.catalog, pace);
    for (const [ref, part] of withFile) {
      if (this.roles.has(part, "file") || this.describesFile(part)) this.described.add(part);
      if (this.described.has(part) && this.carriers.at(-1) !== ref) this.carriers.push(ref);
    }
  }
  /** Tells an attached file from a list or private data with a key of the same name. */
  private describesFile(dict: PDFDict): boolean {
    const files = this.peekValue(dict.get(EF));
    const typed = this.peekValue(dict.get(TYPE)) === name("Filespec");
    if (!(files instanceof PDFDict) || !(typed || FILE_NAMES.some((key) => isText(this.peekValue(dict.get(key)))))) return false;
    return this.entries(files).some(([, file]) => this.peekValue(file) instanceof PDFRawStream);
  }
  /** The dictionary describes an attached file. */
  hasFile(dict: PDFDict): boolean {
    return this.described.has(dict);
  }
  /** The object itself, or undefined when it is damaged. */
  peek(ref: PDFRef): PDFObject | undefined {
    try {
      return this.lookup(ref);
    } catch (error) {
      if (error instanceof Refusal && error.code === "TOO_LARGE") throw error;
      return undefined;
    }
  }

  /** The value behind a reference, or undefined when something is damaged or missing. */
  peekValue(value: PDFObject | undefined): PDFObject | undefined {
    this.spend(1);
    for (let steps = 0; value instanceof PDFRef; steps++) value = steps < 32 ? this.peek(value) : undefined;
    return value === PDFNull ? undefined : value;
  }

  /** Starts a result. All results of one call share its steps, and each may have its own size. `more`: it adds to the last one. */
  begin(more = false): Pace {
    this.cost.results++;
    if (!more) this.cost.growth = 0;
    return this.pace;
  }
  /** Many pages can share one long list. Without a limit, a small file would then keep the thread busy for hours. */
  spend(steps: number) {
    this.pace.spend(steps, STEPS.start + STEPS.each * this.cost.bytes + STEPS.part * this.cost.results);
  }

  /** Bytes that the result may get from its files. */
  get room() {
    return MAX_GROWTH + 2 * this.cost.bytes;
  }
  /** Counts what goes into the result. A small file can have thousands of links that all get the same long text. */
  grow(size: number) {
    this.cost.growth += size;
    // Writing and packing takes time as well.
    this.spend(size >> 2);
    if (this.cost.growth > this.room) throw new Refusal("TOO_LARGE", "The result would repeat a part of the file too often.");
  }

  damaged(message: string) {
    return damaged(message);
  }
  /** The value behind a reference. `null` counts as missing, as the standard says. */
  get(value: PDFObject | undefined): PDFObject | undefined {
    this.spend(1);
    let steps = 0;
    while (value instanceof PDFRef) {
      if (++steps > 32) throw this.damaged("A reference leads nowhere.");
      try {
        value = this.lookup(value);
      } catch (error) {
        throw error instanceof Refusal ? error : this.damaged("The file is damaged.");
      }
    }
    return value === PDFNull ? undefined : value;
  }
  /**
   * The value of an entry that the result does not copy but writes anew. The helpers below give nothing for a value of another
   * kind, so it would disappear without a word. Here such a file is refused, unless nothing is in the value. Whoever writes an
   * entry anew reads it with this.
   */
  entry<Kind extends keyof Kinds>(dict: PDFDict | undefined, key: PDFName, ...kinds: readonly Kind[]): Kinds[Kind] | undefined {
    return this.typed(dict?.get(key), key, ...kinds);
  }
  /** The same for a value that stands under this key somewhere else. */
  typed<Kind extends keyof Kinds>(value: PDFObject | undefined, key: PDFName, ...kinds: readonly Kind[]): Kinds[Kind] | undefined {
    const found = this.get(value);
    if (!found) return undefined;
    for (const kind of kinds) if (IS_KIND[kind](found)) return found;
    if (isEmpty(found)) return undefined;
    throw this.damaged(`The file has a value of a wrong kind for ${this.nameOf(key).slice(0, 100)}.`);
  }
  /** The items of such a list. */
  items(dict: PDFDict | undefined, key: PDFName): PDFObject[] {
    return this.array(this.entry(dict, key, "array"));
  }
  /** A part of the document, named as in the catalog. */
  part(key: string): PDFDict | undefined {
    return this.entry(this.catalog, name(key), "dictionary");
  }
  dict(value: PDFObject | undefined): PDFDict | undefined {
    const found = this.get(value);
    return found instanceof PDFDict ? found : undefined;
  }
  /** A part of a chain or tree. Behind something else in its place, the rest would be lost without a word. */
  node(value: PDFObject | undefined): PDFDict | undefined {
    const found = this.get(value);
    if (found && !(found instanceof PDFDict)) throw this.damaged("A list in the file is damaged.");
    return found;
  }
  array(value: PDFObject | undefined): PDFObject[] {
    const found = this.get(value);
    if (!(found instanceof PDFArray)) return [];
    this.spend(found.size());
    return found.asArray();
  }
  /**
   * The entries of a dictionary. Thousands of places can share a long one, so each look at it counts, as for a list. The
   * code for one file goes through its lists and dictionaries only with the functions here.
   */
  entries(dict: PDFDict | undefined): [PDFName, PDFObject][] {
    const entries = dict?.entries() ?? [];
    this.spend(entries.length);
    return entries;
  }
  /** The same for a copy. It counts against the size of the result, because a large file has many parts to copy. */
  entriesToCopy(dict: PDFDict): [PDFName, PDFObject][] {
    const entries = dict.entries();
    // The brackets and what stands between the parts. The parts count when they are copied.
    this.grow(5 + 2 * entries.length);
    return entries;
  }
  itemsToCopy(list: PDFArray): PDFObject[] {
    this.grow(3 + list.size());
    return list.asArray();
  }
  text(value: PDFObject | undefined): string | undefined {
    const found = this.get(value);
    return isText(found) ? this.shown(found) : undefined;
  }
  nameOf(key: PDFName): string {
    return this.once(this.texts, key, (word) => word.decodeText());
  }
  /** A name or a text as a person sees it. */
  shown(value: Key): string {
    return value instanceof PDFName ? this.nameOf(value) : this.once(this.texts, value, textOf);
  }
  /** The bytes of a name or a text, one letter for each. Inside a file, two names are the same only if their bytes are. */
  bytes(value: Key): string {
    return this.once(this.raw, value, (word) => LATIN1.decode(word.asBytes()));
  }
  /** Decoding is slow, and thousands of entries can refer to one long text. So each text is decoded once, and each use counts. */
  private once<T extends Key>(known: Map<PDFObject, string>, value: T, decode: (value: T) => string) {
    this.spend(value.asString().length >> 3);
    const text = known.get(value) ?? decode(value);
    known.set(value, text);
    return text;
  }
  number(value: PDFObject | undefined): number | undefined {
    const found = this.get(value);
    return found instanceof PDFNumber ? found.asNumber() : undefined;
  }

  pages(limit: number): SourcePage[] {
    const pages: SourcePage[] = [];
    const places = new Map<PDFDict, number>();
    const visited = new Set<PDFDict>();
    type Above = { values: Map<PDFName, PDFObject>; lists: readonly PDFObject[] };
    const walk = (value: PDFObject, { values: above, lists }: Above, top: boolean, parent?: PDFObject): number => {
      const dict = this.dict(value);
      if (!dict) throw damaged("A page is missing.");
      // Some readers go up from the page and some go down to it. They would find different values.
      if (above.size > 0 && dict.get(PARENT) !== parent && [...above.keys()].some((key) => !this.get(dict.get(key))))
        throw damaged("A page names another level above it than the page tree.");
      const values = new Map(above);
      const type = this.get(dict.get(name("Type")));
      const kids = this.get(dict.get(name("Kids")));
      const own = (key: PDFName) => {
        const found = this.get(dict.get(key));
        if (found) values.set(key, dict.get(key)!);
      };
      for (const key of BOXES) this.checkBox(dict.get(key));
      if (kids instanceof PDFArray && type !== name("Page")) {
        // A level that stands in two places would multiply its pages.
        if (visited.has(dict)) throw damaged("The page tree contains itself.");
        visited.add(dict);
        this.levels.add(dict);
        INHERITED.forEach(own);
        const list = this.entry(dict, RESOURCES, "dictionary");
        this.spend(lists.length);
        const next = { values, lists: list ? [...lists, list] : lists };
        const found = kids.asArray().reduce((sum: number, kid) => sum + walk(kid, next, false, value), 0);
        const count = this.get(dict.get(name("Count")));
        if (!(count instanceof PDFNumber) || count.asNumber() !== found)
          throw damaged("The page tree has another number of pages than it says.");
        return found;
      }
      if (top || !(value instanceof PDFRef) || (type && type !== name("Page"))) throw damaged("The page tree is damaged.");
      if (pages.length >= limit) throw new Refusal("TOO_MANY_PAGES", "The file has more pages than allowed.");
      const count = (places.get(dict) ?? 0) + 1;
      if (count > MAX_REPEATS) throw new Refusal("TOO_LARGE", `The file shows one page in more than ${MAX_REPEATS} places.`);
      places.set(dict, count);
      this.checkContent(dict.get(name("Contents")));
      pages.push({ ref: value, dict, inherited: above, lists });
      return 1;
    };
    const root = this.catalog.get(name("Pages"));
    if (!root) throw damaged("The file has no pages.");
    walk(root, { values: new Map(), lists: [] }, true);
    if (pages.length === 0) throw damaged("The file has no pages.");
    return pages;
  }

  /** Readers do different things with a box that has not four numbers. */
  checkBox(value: PDFObject | undefined) {
    const box = this.get(value);
    if (box && !(box instanceof PDFArray && box.size() === 4 && box.asArray().every((item) => this.number(item) !== undefined)))
      throw this.damaged("A box in the file does not have four numbers.");
  }
  /** The names in the content of a page, a picture, a pattern or a letter. */
  async content(stream: PDFRawStream, pace: Pace): Promise<Content> {
    const known = this.named.get(stream.dict);
    if (known) return known;
    if (this.get(stream.dict.get(name("F")))) throw new Refusal("UNSUPPORTED", "The content of a page lies in another file.");
    const work = this.unpack(stream, this.pace.contentCost);
    let step = work.next();
    for (; !step.done; step = work.next()) if (pace.due) await pace.pause();
    const content = await readNames(step.value, pace);
    this.named.set(stream.dict, content);
    return content;
  }
  /** A page may be empty, but its content must not be missing. */
  private checkContent(value: PDFObject | undefined) {
    const found = this.get(value);
    if (!value || value === PDFNull || found instanceof PDFRawStream || (found && this.contents.has(found))) return;
    if (!(found instanceof PDFArray) || found.asArray().some((item) => !(this.get(item) instanceof PDFRawStream)))
      throw this.damaged("The content of a page is missing.");
    this.contents.add(found);
  }

  /** All pairs of a name tree or number tree, in their order. */
  tree(value: PDFObject | undefined, list: "Names" | "Nums"): readonly [key: PDFObject, value: PDFObject][] {
    const top = this.node(value);
    const known = top && this.trees.get(top);
    if (known) return known;
    const pairs: [PDFObject, PDFObject][] = [];
    const visited = new Set<PDFDict>();
    const walk = (node: PDFObject | undefined) => {
      const dict = this.node(node);
      if (!dict) return;
      if (visited.has(dict)) throw this.damaged("A list in the file contains itself.");
      visited.add(dict);
      const [items, kids] = [this.items(dict, name(list)), this.items(dict, name("Kids"))];
      if (dict.keys().length > 0 && !dict.has(name(list)) && !dict.has(name("Kids")))
        throw this.damaged("A list in the file has no entries.");
      if (items.length % 2 !== 0) throw this.damaged("A list in the file misses a key or a value.");
      for (let i = 0; i < items.length; i += 2) {
        const key = this.get(items[i]);
        if (list === "Names" ? !isText(key) : !(key instanceof PDFNumber)) throw this.damaged("A list in the file has a wrong key.");
        pairs.push([key as PDFObject, items[i + 1]!]);
      }
      for (const kid of kids) walk(kid);
    };
    walk(value);
    if (top) this.trees.set(top, pairs);
    return pairs;
  }
}
