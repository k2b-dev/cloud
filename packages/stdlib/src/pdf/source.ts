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

/** Ends the work with a named error. */
export class Refusal extends Error {
  constructor(
    readonly code: PdfErrorCode,
    message: string,
    readonly document?: number,
  ) {
    super(message);
  }
}
const damaged = (message: string) => new Refusal("DAMAGED", message);

/** Lets other work run between steps and stops the work when the signal says so. */
export class Pace {
  private since = performance.now();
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
/** The only way here to read a text, so that two files with the same name in different encodings mean the same name. */
export const textOf = (value: PDFString | PDFHexString): string => {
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
    const utf16 = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe);
    if (!utf16) text = text.replace(/\ufffd/g, (_, at: number) => String.fromCharCode(bytes[at]!));
  }
  // A mark of the language may stand between two escape characters. It is no part of the text.
  return text.replace(/\x1b[^\x1b]*(?:\x1b|$)/g, "");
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
 * What reading one file may cost. Everything that a file holds or unpacks to is counted here, at the lowest place that reads
 * it. The limits grow with the size of the file, so a small file can never be as much work as a large one.
 */
class Cost {
  /** Unpacked size of all packed objects, cross-reference tables and metadata of a file. */
  private static readonly UNPACKED = { start: 16 * MIB, each: 32, most: 128 * MIB };
  /** Values, names, and rows of the cross-reference tables. Each takes about 100 bytes of memory. */
  private static readonly PARTS = { start: 1_000_000, each: 4 };
  /** How often a parser may go over the same bytes. Comments and the look at what follows are read more than once. */
  private static readonly TIMES = 8;
  private unpacked = 0;
  private parts = 0;
  private passed = 0;
  constructor(private readonly size: number) {}
  /** Bytes of the file and of what it unpacked to so far. */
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
/** Parts of one object. It is read without a pause. Four letters of a long word or text count as one part. */
const MAX_OBJECT = 1_000_000;
/** List items that one call looks at. A small file can repeat them. */
const MAX_STEPS = 20_000_000;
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
  readonly offsets = new Map<number, number>();
  private readonly reader: Reader;
  constructor(
    stream: PDFRawStream,
    private readonly first: number,
    count: number,
    cost: Cost,
  ) {
    super(stream);
    this.reader = new Reader(this.bytes, cost);
    for (let i = 0; i < count; i++) {
      cost.count(1);
      this.skipWhitespaceAndComments();
      const number = this.parseRawInt();
      this.skipWhitespaceAndComments();
      this.offsets.set(number, this.parseRawInt());
    }
  }
  read(number: number): PDFObject {
    const offset = this.offsets.get(number);
    if (offset === undefined) throw damaged(`Object ${number} is missing.`);
    this.bytes.moveTo(this.first + offset);
    return this.reader.one(() => this.parseObject());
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
};

const EF = name("EF");
const TYPE = name("Type");
const PARENT = name("Parent");
const BOXES = ["MediaBox", "CropBox"].map(name);
const PAGE_KEYS = ["Contents", "Resources", "MediaBox"].map(name);
/** A page does not always say what it is. */
const looksLikePage = (dict: PDFDict) =>
  !dict.has(TYPE) && !dict.has(name("Subtype")) && dict.get(PARENT) instanceof PDFRef && PAGE_KEYS.some((key) => dict.has(key));
/** Kinds of objects that make up the document around the content of its pages. */
const FRAME = new Set(
  ["Catalog", "Pages", "Page", "Outlines", "StructTreeRoot", "StructElem", "DPart", "DPartRoot", "Thread", "Bead"].map(name),
);
const INHERITED = ["Resources", "MediaBox", "CropBox", "Rotate"].map(name);
/** Lists of what the content of a page can use. */
const USED = ["XObject", "Font", "Pattern", "ExtGState", "Shading", "Properties", "ColorSpace"];
/**
 * Lists whose keys are names that a program or a person chose, by the entry that leads to them. With further names, the
 * lists stand under these names inside the entry. A font can have the name `SE` and a state of a button the name `P`. Such
 * a name never means what the same key means elsewhere, so all code asks `Source.named` before it looks at a key that can
 * stand anywhere. The old list of places, the data about the document and halftones for several colors are such lists too.
 */
export const NAME_LISTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Resources", USED],
  ["DR", USED],
  ["CharProcs", []],
  ["AP", ["N", "R", "D"]],
  ["Colorants", []],
  ["MixingHints", ["Solidities", "DotGain"]],
  ["SpectralData", []],
  ["FD", []],
  ["RoleMap", []],
  ["RoleMapNS", []],
  ["ClassMap", []],
  ["PieceInfo", []],
  ["Extensions", []],
  ["Schema", []],
  ["InitialFields", []],
  ["CI", []],
  ["I", []], // The data about an article.
  ["PTEX.InfoDict", []], // The data about a file that TeX took a picture from.
  ["DPM", []],
]);
const LISTS = [...NAME_LISTS].map(([key, inside]) => [name(key), inside.map(name)] as const);
const HALFTONE = name("HalftoneType");
/** What these lists hold is private data: no part of the standard says what a key in it means, on any level. */
export const DATA: ReadonlySet<PDFName> = new Set(["Properties", "ClassMap", "PieceInfo", "DPM", "Info", "I", "PTEX.InfoDict"].map(name));
const INFO = name("Info");
const [A, S, P] = [name("A"), name("S"), name("P")];
const FILE_NAMES = ["F", "UF", "DOS", "Mac", "Unix"].map(name);
/** What each part of the document leads to. Private data can have a `Type` of the same name, such as `Page` for an artifact. */
const LEADS = new Map(
  Object.entries({
    Catalog: "Pages",
    Pages: "Kids",
    Page: "Parent",
    Outlines: "First",
    StructTreeRoot: "K",
    StructElem: "P",
    DPart: "Parent",
    DPartRoot: "DPartRootNode",
    Thread: "F",
    Bead: "N",
  }).map(([kind, key]) => [name(kind), name(key)]),
);

/** One file, read on demand. Everything that is reached and does not fit ends with `DAMAGED`. */
export class Source {
  readonly trailer: PDFDict;
  readonly catalog: PDFDict;
  readonly version: readonly [major: number, minor: number];
  /** The file packs its objects, so the result does too. */
  readonly packed: boolean;
  private readonly lookup: (ref: PDFRef) => PDFObject | undefined;
  private readonly decode: (stream: PDFRawStream) => Uint8Array;
  readonly refs: () => Iterable<PDFRef>;
  /** Objects that hold the description of an attached file. */
  readonly carriers: PDFRef[] = [];
  /** Lists whose keys are names that somebody chose, each with the entry that leads to it, and all private data. */
  readonly named = new Map<PDFDict, PDFName>();
  /** Parts of an older state of the document that only private data leads to. */
  readonly past = new Set<PDFRef>();
  /** Objects that only private data leads to. */
  readonly hidden = new Set<PDFRef>();
  /** Descriptions of attached files. */
  private readonly described = new Set<PDFDict>();
  /** The content of attached files, also of those that nothing describes. */
  readonly embedded = new Set<PDFRef>();
  private readonly trees = new Map<PDFDict, readonly [key: PDFObject, value: PDFObject][]>();
  /** Objects that belong to the frame of the document, with their kind. Older states of the file count as well. */
  readonly frame = new Map<PDFRef, PDFName>();
  /** Lists of page content that are fine. Pages can share one. */
  private readonly contents = new Set<PDFObject>();
  private readonly texts = new Map<PDFObject, string>();
  private readonly addresses = new Map<PDFObject, string>();
  private readonly raw = new Map<PDFObject, string>();
  private steps = 0;
  private growth = 0;
  private readonly cost: Cost;
  /** The position of the file in the call, for errors that show up while several files are at work. */
  document?: number;

  private constructor(parts: {
    trailer: PDFDict;
    version: [number, number];
    packed: boolean;
    lookup: (ref: PDFRef) => PDFObject | undefined;
    decode: (stream: PDFRawStream) => Uint8Array;
    refs: () => Iterable<PDFRef>;
    cost: Cost;
  }) {
    this.cost = parts.cost;
    this.trailer = parts.trailer;
    this.packed = parts.packed;
    this.lookup = parts.lookup;
    this.decode = parts.decode;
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
    const cost = new Cost(bytes.length);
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
    /** Unpacks a stream. Whatever the file packs is read with this, because the library itself has no limit. */
    const decode = (stream: PDFRawStream): Uint8Array => {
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
        if (predictor < 10 || setting("Colors", 1) !== 1 || setting("BitsPerComponent", 8) !== 8)
          throw damaged("Unknown filter in the file.");
        data = unfilter(data, setting("Columns", 1));
      }
      return data;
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
      // A file for old and new programs hides its packed objects: the table calls them free, this stream has them.
      const hidden = trailer.get(name("XRefStm"));
      if (hidden instanceof PDFNumber && !hiddenSeen.has(hidden.asNumber())) {
        hiddenSeen.add(hidden.asNumber());
        readStream(skip(hidden.asNumber() + shift));
      }
      for (const [number, entry] of rows) add(number, entry);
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
    const parts = { trailer, packed, lookup, decode, refs, cost, version: [Number(header[1]), Number(header[2])] as [number, number] };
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
      eachPart(value, (part) => {
        if (part instanceof PDFDict && part.has(EF)) withFile.push([ref, part]);
      });
      if (value instanceof PDFRawStream && this.peekValue(value.dict.get(TYPE)) === name("EmbeddedFile")) this.embedded.add(ref);
      if (pace.due) await pace.pause();
    }
    const judged = await this.findRoles(pace);
    const untyped: [PDFRef, parent: PDFRef][] = [];
    for (const ref of this.refs()) {
      const value = this.peek(ref);
      if (!(value instanceof PDFDict) || this.named.has(value)) continue;
      const kind = this.peekValue(value.get(TYPE));
      const parent = value.get(PARENT);
      if (kind instanceof PDFName && FRAME.has(kind)) this.frame.set(ref, kind);
      else if (parent instanceof PDFRef && looksLikePage(value)) untyped.push([ref, parent]);
      if (pace.due) await pace.pause();
    }
    // Readers also show a page that does not say what it is.
    for (const [ref, parent] of untyped) if (this.frame.get(parent) === name("Pages")) this.frame.set(ref, name("Page"));
    for (const [ref, part] of withFile) {
      if (!judged.has(part) && this.describesFile(part)) this.described.add(part);
      if (this.described.has(part) && this.carriers.at(-1) !== ref) this.carriers.push(ref);
    }
  }
  /**
   * Goes from the catalog through everything that the standard gives a meaning. What only private data leads to after that is
   * private as well, whether it stands inside the data or in objects of its own. A link on a page stays a link, although
   * private data names it, too. Gives all dictionaries with files that it came by.
   */
  private async findRoles(pace: Pace): Promise<ReadonlySet<PDFDict>> {
    const judged = new Set<PDFDict>();
    const seen = new Set<PDFRef>();
    const hidden: PDFObject[] = [];
    const mark = (value: PDFObject | undefined, key: PDFName) => {
      const list = this.peekValue(value);
      // In a damaged file, a part of the document can stand where such a list belongs.
      if (list instanceof PDFDict && !(value instanceof PDFRef && this.isPart(list))) this.named.set(list, key);
    };
    /** `inside`: everything here is private data. */
    const walk = async (open: PDFObject[], inside: boolean) => {
      for (let next = open.pop(); next; next = open.pop()) {
        let value: PDFObject | undefined = next;
        if (next instanceof PDFRef) {
          if (seen.has(next)) continue;
          seen.add(next);
          if (pace.due) await pace.pause();
          value = this.peekValue(next);
          if (inside && value instanceof PDFDict && this.isPart(value)) {
            this.past.add(next);
            continue;
          }
          if (inside) this.hidden.add(next);
        }
        if (value instanceof PDFArray) for (const item of value.asArray()) open.push(item);
        const dict = value instanceof PDFRawStream ? value.dict : value;
        if (!(dict instanceof PDFDict)) continue;
        if (inside) this.named.set(dict, name("PieceInfo"));
        else if (!this.named.has(dict)) this.findLists(dict, mark);
        const list = this.named.get(dict);
        if (dict.has(EF)) {
          judged.add(dict);
          if (!list || this.describesFile(dict)) this.described.add(dict);
        }
        // A comment has no `S`, and an action has no `P`.
        const isTag = !list && dict.has(A) && dict.has(P) && this.peekValue(dict.get(S)) instanceof PDFName;
        for (const [key, part] of dict.entries())
          (!inside && ((list && DATA.has(list)) || (isTag && key === A)) ? hidden : open).push(part);
      }
    };
    mark(this.catalog.get(name("Dests")), name("Dests"));
    mark(this.trailer.get(INFO), INFO);
    await walk(
      [this.trailer.get(name("Root")), this.trailer.get(INFO)].flatMap((value) => value ?? []),
      false,
    );
    await walk(hidden, true);
    return judged;
  }
  private findLists(dict: PDFDict, mark: (value: PDFObject | undefined, key: PDFName) => void) {
    for (const [key, inside] of LISTS) {
      if (!dict.has(key)) continue;
      if (inside.length === 0) mark(dict.get(key), key);
      const above = inside.length > 0 && this.peekValue(dict.get(key));
      if (above instanceof PDFDict) for (const list of inside) mark(above.get(list), list);
    }
    const halftone = dict.has(HALFTONE) && this.peekValue(dict.get(HALFTONE));
    if (halftone instanceof PDFNumber && halftone.asNumber() === 5) this.named.set(dict, HALFTONE);
  }
  /** A page or another part of the document. It leads to its neighbors, and private data of the same type does not. */
  private isPart(dict: PDFDict): boolean {
    const type = this.peekValue(dict.get(TYPE));
    const kind = !type && looksLikePage(dict) ? name("Page") : type;
    const key = kind instanceof PDFName ? LEADS.get(kind) : undefined;
    const next = key && dict.get(key);
    const found = this.peekValue(next);
    if (kind === name("Page")) return next instanceof PDFRef && found instanceof PDFDict && found.has(name("Kids"));
    if (found instanceof PDFArray) return found.asArray().some((item) => item instanceof PDFRef);
    return next instanceof PDFRef && found instanceof PDFDict;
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
    for (let steps = 0; value instanceof PDFRef; steps++) value = steps < 32 ? this.peek(value) : undefined;
    return value === PDFNull ? undefined : value;
  }

  /** Counts again for the result. Reading the file and writing the result may take that many steps each. */
  begin() {
    this.steps = 0;
    this.growth = 0;
  }
  /** Many pages can share one long list. Without a limit, a small file would then keep the thread busy for hours. */
  spend(steps: number) {
    this.steps += steps;
    if (this.steps > MAX_STEPS) throw new Refusal("TOO_LARGE", "The file repeats its parts too often.", this.document);
  }

  /** Bytes that the result may get from this file. */
  get room() {
    return MAX_GROWTH + 2 * this.cost.bytes;
  }
  /** Counts what goes into the result. A small file can have thousands of links that all get the same long text. */
  grow(size: number) {
    this.growth += size;
    if (this.growth > this.room) throw new Refusal("TOO_LARGE", "The result would repeat a part of the file too often.", this.document);
  }

  damaged(message: string) {
    return new Refusal("DAMAGED", message, this.document);
  }
  /** The value behind a reference. `null` counts as missing, as the standard says. */
  get(value: PDFObject | undefined): PDFObject | undefined {
    let steps = 0;
    while (value instanceof PDFRef) {
      if (++steps > 32) throw this.damaged("A reference leads nowhere.");
      try {
        value = this.lookup(value);
      } catch (error) {
        throw error instanceof Refusal ? new Refusal(error.code, error.message, this.document) : this.damaged("The file is damaged.");
      }
    }
    return value === PDFNull ? undefined : value;
  }
  /** The content of a stream, or undefined when it is damaged or packed in an unknown way. */
  unpack(stream: PDFRawStream): Uint8Array | undefined {
    try {
      return this.decode(stream);
    } catch (error) {
      if (error instanceof Refusal && error.code === "TOO_LARGE") throw new Refusal(error.code, error.message, this.document);
      return undefined;
    }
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
  /** A name as the characters that its bytes stand for. */
  word(value: PDFObject | undefined): string | undefined {
    const found = this.get(value);
    return found instanceof PDFName ? this.nameOf(found) : undefined;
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
  /** The address of a link, which is no text for people. */
  address(value: PDFObject | undefined): string | undefined {
    const found = this.get(value);
    return isText(found) ? this.once(this.addresses, found, (text) => new TextDecoder().decode(text.asBytes())) : undefined;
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
    const walk = (value: PDFObject, above: Map<PDFName, PDFObject>, top: boolean, parent?: PDFObject): number => {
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
        INHERITED.forEach(own);
        const found = kids.asArray().reduce((sum: number, kid) => sum + walk(kid, values, false, value), 0);
        const count = this.get(dict.get(name("Count")));
        if (!(count instanceof PDFNumber) || count.asNumber() !== found)
          throw damaged("The page tree has another number of pages than it says.");
        return found;
      }
      if (top || !(value instanceof PDFRef) || (type && type !== name("Page"))) throw damaged("The page tree is damaged.");
      if (pages.length >= limit) throw new Refusal("TOO_MANY_PAGES", "The files have more pages than allowed.");
      const count = (places.get(dict) ?? 0) + 1;
      if (count > MAX_REPEATS) throw new Refusal("TOO_LARGE", `The file shows one page in more than ${MAX_REPEATS} places.`);
      places.set(dict, count);
      this.checkContent(dict.get(name("Contents")));
      pages.push({ ref: value, dict, inherited: above });
      return 1;
    };
    const root = this.catalog.get(name("Pages"));
    if (!root) throw damaged("The file has no pages.");
    walk(root, new Map(), true);
    if (pages.length === 0) throw damaged("The file has no pages.");
    return pages;
  }

  /** Readers do different things with a box that has not four numbers. */
  checkBox(value: PDFObject | undefined) {
    const box = this.get(value);
    if (box && !(box instanceof PDFArray && box.size() === 4 && box.asArray().every((item) => this.number(item) !== undefined)))
      throw this.damaged("A box in the file does not have four numbers.");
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
      const [items, kids] = [this.array(dict.get(name(list))), this.array(dict.get(name("Kids")))];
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
