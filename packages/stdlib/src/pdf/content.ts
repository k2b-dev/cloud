import { type Pace, Refusal } from "./source";

/** What the content of a page leaves open at its end. New content behind it would get all of this as well. */
export type OpenEnd = {
  /** Graphics states that were saved and not restored: `q` without `Q`. */
  states: number;
  /** A text that was begun and not ended: `BT` without `ET`. */
  text: boolean;
  /** Marked content that was not ended: `BDC` without `EMC`. It can belong to a layer that is not shown. */
  marks: number;
};
export type PageContent = {
  /** One-based number of the page. */
  number: number;
  /** All streams of the page, with a line end between two of them. */
  bytes: Uint8Array;
  /** The positions of these line ends. */
  joints: readonly number[];
  /** How many numbers one dot has in a color space that the page names itself. */
  channelsOf: (space: string) => number | undefined;
  /** What the data of a picture unpacks to, or undefined when it is damaged. */
  unpackedSize: (data: Uint8Array, filters: readonly string[], settings: { early: boolean }) => Promise<number | undefined>;
};

const MIDWAY = "It ends in the middle of an instruction, a text or a picture.";
const NO_END = "The end of a picture in it is not certain.";
const NOT_CHECKED = "It holds a picture that cannot be checked, for example a mask that is packed as fax.";
const CUT_APART = "A text, a comment or a picture goes on from one part of it to the next.";
const NO_INSTRUCTION = "It holds a word that is no instruction of a PDF.";

const code = (char: string) => char.charCodeAt(0);
const [SPACE, DELIMITER, REGULAR] = [0, 1, 2];
/** The kind of each byte. */
const KINDS = new Uint8Array(256).fill(REGULAR);
for (const char of "\0\t\n\f\r ") KINDS[code(char)] = SPACE;
for (const char of "()<>[]{}/%") KINDS[code(char)] = DELIMITER;
const OPEN = code("(");
const CLOSE = code(")");
const LESS = code("<");
const GREATER = code(">");
const LIST = code("[");
const LIST_END = code("]");
const SLASH = code("/");
const COMMENT = code("%");
const ESCAPE = code("\\");
const TILDE = code("~");
const E = code("E");
const I = code("I");
const LF = 10;
const CR = 13;
const isLineEnd = (byte: number | undefined) => byte === LF || byte === CR;
const isSpace = (byte: number | undefined) => byte !== undefined && KINDS[byte] === SPACE;

/** Everything that content can do, with the number of values that it takes. */
const OPERATORS = new Map(
  `b0 B0 b*0 B*0 BDC2 BI0 BMC1 BT0 BX0 c6 cm6 CS1 cs1 d2 d00 d16 Do1 DP2 EMC0 ET0 EX0 f0 F0 f*0 G1 g1 gs1 h0 i1 j1 J1 K4 k4 l2 m2
  M1 MP1 n0 q0 Q0 re4 RG3 rg3 ri1 s0 S0 SC0 sc0 SCN0 scn0 sh1 T*0 Tc1 Td2 TD2 Tf2 Tj1 TJ1 TL1 Tm6 Tr1 Ts1 Tw1 Tz1 v4 w1 W0 W*0 y4 '1 "3`
    .split(/\s/)
    .filter(Boolean)
    .map((entry): [string, number] => [entry.slice(0, -1), Number(entry.at(-1))]),
);
/** Those that take as many values as a color has. */
const ANY_COUNT = new Set(["SC", "sc", "SCN", "scn"]);
/** pdf.js stops reading a page behind this many values without an operator. */
const MAX_VALUES = 33;
const MAX_DEPTH = 100;

type Kind = "number" | "name" | "text" | "word" | "list" | "dictionary";
type Group = { dictionary: boolean; count: number; start: number };

const LONG: Record<string, string> = {
  W: "Width",
  H: "Height",
  BPC: "BitsPerComponent",
  CS: "ColorSpace",
  IM: "ImageMask",
  F: "Filter",
  DP: "DecodeParms",
};
const FILTERS: Record<string, string> = {
  A85: "ASCII85Decode",
  AHx: "ASCIIHexDecode",
  Fl: "FlateDecode",
  LZW: "LZWDecode",
  RL: "RunLengthDecode",
  CCF: "CCITTFaxDecode",
  DCT: "DCTDecode",
};
const KNOWN_FILTERS = new Set(Object.values(FILTERS));
/** Fax and JPEG. Nothing here unpacks them. */
const CLOSED_FILTERS = new Set(["CCITTFaxDecode", "DCTDecode"]);
const CHANNELS: Record<string, number> = { G: 1, DeviceGray: 1, RGB: 3, DeviceRGB: 3, CMYK: 4, DeviceCMYK: 4 };
/** How far pdf.js looks behind a possible end of a picture: for letters, and for the next operator. */
const [LETTERS_AHEAD, OPERATOR_AHEAD] = [15, 75];
/** Packed data has a sum at its end that Poppler leaves unread. */
const TAIL = 16;

/**
 * Reads the content of one page. It refuses whatever two readers could understand in different ways: a wrong count at the
 * end would move or change what the page draws, or what is put on it.
 */
class Reader {
  private readonly bytes: Uint8Array;
  private at = 0;
  private joint = 0;
  private readonly open: Group[] = [];
  private values: Kind[] = [];
  /** The entries of a picture, as they are written. */
  private picture: string[] | undefined;
  /** The last picture, until the next operator shows that pdf.js takes the same end. */
  private ended: { at: number } | undefined;
  private readonly lastMark: number;
  private readonly end: OpenEnd = { states: 0, text: false, marks: 0 };

  constructor(private readonly content: PageContent) {
    this.bytes = content.bytes;
    let mark = this.bytes.length;
    do mark = this.bytes.lastIndexOf(E, mark - 1);
    while (mark > 0 && !this.isMark(mark));
    this.lastMark = mark;
  }

  async read(pace: Pace): Promise<OpenEnd> {
    const { bytes } = this;
    for (let next = 0; this.at < bytes.length; ) {
      if (this.at >= next) {
        next = this.at + 64 * 1024;
        if (pace.due) await pace.pause();
      }
      const byte = bytes[this.at]!;
      const start = this.at;
      if (KINDS[byte] === SPACE) this.at++;
      else if (KINDS[byte] === REGULAR) {
        this.run();
        const word = this.word(start);
        if (word === "ID" && this.picture) await this.endPicture(this.picture, pace);
        else if (word !== undefined) this.operator(word);
      } else this.delimiter(byte);
    }
    if (this.open.length > 0 || this.values.length > 0 || this.picture) throw this.unclear(MIDWAY);
    if (this.ended && this.lastMark > this.ended.at) throw this.unclear(NO_END);
    return this.end;
  }

  private unclear(why: string) {
    return new Refusal("PAGE_UNCLEAR", `Page ${this.content.number} cannot take a picture, because its content is not clear. ${why}`);
  }

  /** Moves behind the letters and digits here. Between two streams there is always a new word. */
  private run() {
    while (this.at < this.bytes.length && KINDS[this.bytes[this.at]!] === REGULAR) this.at++;
  }
  /** Everything from `start` up to `end` must lie in one stream. */
  private inOne(start: number, end: number) {
    const { joints } = this.content;
    while ((joints[this.joint] ?? Number.POSITIVE_INFINITY) < start) this.joint++;
    if ((joints[this.joint] ?? Number.POSITIVE_INFINITY) < end) throw this.unclear(CUT_APART);
  }

  private delimiter(byte: number) {
    const { bytes } = this;
    const start = this.at;
    if (byte === COMMENT) {
      while (this.at < bytes.length && !isLineEnd(bytes[this.at])) this.at++;
      this.inOne(start, this.at + 1);
    } else if (byte === SLASH) {
      this.at++;
      this.run();
      this.value("name", start);
    } else if (byte === OPEN) {
      let depth = 0;
      do {
        if (bytes[this.at] === ESCAPE) this.at++;
        else if (bytes[this.at] === OPEN) depth++;
        else if (bytes[this.at] === CLOSE) depth--;
        this.at++;
      } while (depth > 0 && this.at < bytes.length);
      if (depth > 0 || this.at > bytes.length) throw this.unclear(MIDWAY);
      this.inOne(start, this.at);
      this.value("text", start);
    } else if (byte === LIST || (byte === LESS && bytes[start + 1] === LESS)) {
      if (this.open.length === MAX_DEPTH) throw this.unclear("Its lists are nested too deeply.");
      this.at += byte === LIST ? 1 : 2;
      this.open.push({ dictionary: byte === LESS, count: 0, start });
    } else if (byte === LESS) {
      this.at = bytes.indexOf(GREATER, start) + 1;
      if (this.at === 0) throw this.unclear(MIDWAY);
      this.inOne(start, this.at);
      this.value("text", start);
    } else {
      const group = this.open.pop();
      const fits = group?.dictionary ? byte === GREATER && bytes[start + 1] === GREATER && group.count % 2 === 0 : byte === LIST_END;
      if (!group || !fits) throw this.unclear("It has a bracket too many, or a list that is damaged.");
      this.at += group.dictionary ? 2 : 1;
      this.value(group.dictionary ? "dictionary" : "list", group.start);
    }
  }

  /** Reads a number or a word. Gives the operator that ends here, if there is one. */
  private word(start: number): string | undefined {
    const { bytes } = this;
    let at = start;
    if (bytes[at] === 43 || bytes[at] === 45) at++;
    let digits = 0;
    for (let dots = 0; at < this.at; at++) {
      const byte = bytes[at]!;
      if (byte >= 48 && byte <= 57) digits++;
      else if (byte !== 46 || dots++ > 0) break;
    }
    if (digits > 0) this.value("number", start, at);
    else at = start;
    if (at === this.at) return undefined;
    const word = this.at - at > 5 ? "" : String.fromCharCode(...bytes.subarray(at, this.at));
    if (word === "true" || word === "false" || (word === "null" && this.open.length > 0)) {
      if (digits > 0) throw this.unclear(NO_INSTRUCTION);
      return this.value("word", start);
    }
    if (word === "ID" && this.picture) return word;
    if (!OPERATORS.has(word)) throw this.unclear(NO_INSTRUCTION);
    if (this.open.length > 0 || this.picture) throw this.unclear("An instruction stands inside a list or a picture.");
    return word;
  }

  private value(kind: Kind, start: number, end = this.at): undefined {
    const group = this.open.at(-1);
    if (group) {
      if (group.dictionary && group.count % 2 === 0 && kind !== "name")
        throw this.unclear("It has a bracket too many, or a list that is damaged.");
      group.count++;
    } else if (this.picture) {
      if (this.picture.length === 2 * MAX_VALUES) throw this.unclear(NO_END);
      this.picture.push(String.fromCharCode(...this.bytes.subarray(start, Math.min(end, start + 200))));
    } else {
      this.values.push(kind);
      if (this.values.length > MAX_VALUES) throw this.unclear("It has values without an instruction.");
    }
  }

  private operator(word: string) {
    const { values, end, ended } = this;
    this.values = [];
    const count = OPERATORS.get(word)!;
    if (values.length < count) throw this.unclear("An instruction in it has too few values.");
    if (ended) {
      // Otherwise pdf.js goes on to the next mark that looks like an end, and draws nothing of what is between.
      const sure =
        this.at <= ended.at + OPERATOR_AHEAD &&
        (ANY_COUNT.has(word) || values.length === count) &&
        !values.some((kind) => kind === "list" || kind === "dictionary");
      if (!sure && this.lastMark > ended.at) throw this.unclear(NO_END);
      this.ended = undefined;
    }
    if (word === "q") end.states++;
    else if (word === "Q") {
      if (end.states === 0) throw this.unclear("It restores a state that it did not save.");
      end.states--;
    } else if (word === "BT") end.text = true;
    else if (word === "ET") end.text = false;
    else if (word === "BMC" || word === "BDC") {
      const list = values.at(-1);
      if (values.at(-count) !== "name" || (list !== "name" && list !== "dictionary")) throw this.unclear("A mark in it is damaged.");
      end.marks++;
    } else if (word === "EMC") end.marks = Math.max(0, end.marks - 1);
    else if (word === "BI") this.picture = [];
  }

  /** `EI` with a space or line end behind it. */
  private isMark(at: number) {
    const behind = this.bytes[at + 2];
    return this.bytes[at] === E && this.bytes[at + 1] === I && (behind === 32 || isLineEnd(behind));
  }
  private nextMark(from: number) {
    let at = this.bytes.indexOf(E, from);
    while (at >= 0 && !this.isMark(at)) at = this.bytes.indexOf(E, at + 1);
    return at;
  }
  /** Whether pdf.js knows from the bytes at `at` that the picture goes on: they are no letters. */
  private isData(at: number) {
    const ahead = this.bytes.subarray(at, at + LETTERS_AHEAD);
    return ahead.some((byte, index) => !isLineEnd(byte) && (byte < 32 || byte > 127) && (byte !== 0 || ahead[index + 1] === 0));
  }

  /** Where the data of a picture ends by itself: undefined when it has no end mark, and -1 when the mark is missing. */
  private ownEnd(filter: string | undefined, start: number): number | undefined {
    const { bytes } = this;
    if (filter === "ASCIIHexDecode") return bytes.indexOf(GREATER, start) + 1 || -1;
    if (filter === "ASCII85Decode") {
      const at = bytes.indexOf(TILDE, start);
      return at >= 0 && bytes[at + 1] === GREATER ? at + 2 : -1;
    }
    if (filter !== "DCTDecode") return undefined;
    for (let at = bytes.indexOf(0xff, start); at >= 0; ) {
      const marker = bytes[at + 1] ?? 0;
      if (marker === 0xd9) return at + 2;
      let next = at + (marker === 0xff ? 1 : 2);
      if (marker >= 0xc0 && marker !== 0xff && (marker < 0xd0 || marker > 0xd8)) {
        const length = (bytes[at + 2] ?? 0) * 256 + (bytes[at + 3] ?? 0);
        if (length < 2 || marker === 0xc8 || (marker >= 0xf0 && marker !== 0xfe)) return -1;
        next += length;
      }
      at = bytes.indexOf(0xff, next);
    }
    return -1;
  }

  /** Moves behind the end of a picture. Its data can hold any byte, also `EI` or `Q`. */
  private async endPicture(entries: readonly string[], pace: Pace) {
    const { bytes } = this;
    const { filters, size, early } = this.describe(entries);
    const start = this.at + 1;
    if (!isSpace(bytes[this.at])) throw this.unclear(NO_END);
    let mark: number;
    let dataEnd = this.ownEnd(filters[0], start);
    if (dataEnd !== undefined) {
      if (dataEnd < 0) throw this.unclear(NO_END);
      mark = dataEnd;
      while (isSpace(bytes[mark])) mark++;
      if (!this.isMark(mark)) throw this.unclear(NO_END);
    } else {
      mark = this.nextMark(start);
      while (mark >= 0 && this.isData(mark + 3)) {
        mark = this.nextMark(mark + 1);
        if (pace.due) await pace.pause();
      }
      if (mark <= start || !isSpace(bytes[mark - 1])) throw this.unclear(NO_END);
      dataEnd = mark;
      this.ended = { at: mark + 3 };
    }
    this.inOne(this.at, mark + 2);
    const data = bytes.subarray(start, dataEnd);
    if (filters.length === 0) {
      if (data.length < size || !data.subarray(size).every((byte) => isSpace(byte))) throw this.unclear(NO_END);
    } else {
      // Poppler reads as much as the dots need, and then takes the next `EI`.
      let unread = 0;
      if (!filters.some((filter) => CLOSED_FILTERS.has(filter))) {
        const unpacked = await this.content.unpackedSize(data, filters, { early });
        if (unpacked === undefined || unpacked < size) throw this.unclear(NO_END);
        const summed = filters.includes("FlateDecode") || filters.includes("LZWDecode");
        if (unpacked === size && filters[0] !== "ASCIIHexDecode") unread = summed ? Math.max(0, data.length - TAIL) : data.length;
      }
      for (let at = data.indexOf(E, unread); at >= 0; at = data.indexOf(E, at + 1)) if (data[at + 1] === I) throw this.unclear(NO_END);
    }
    this.at = mark + 2;
    this.picture = undefined;
  }

  /** The filters of a picture and the number of bytes that its dots take. */
  private describe(written: readonly string[]) {
    const entries = new Map<string, string>();
    for (let index = 0; index < written.length; index += 2) {
      const [key, value] = [written[index]!, written[index + 1]];
      const long = LONG[key.slice(1)] ?? key.slice(1);
      if (!key.startsWith("/") || key.includes("#") || value === undefined || entries.has(long)) throw this.unclear(NO_END);
      entries.set(long, value);
    }
    const names = (key: string) =>
      (entries.get(key) ?? "")
        .replace("[", "")
        .replace("]", "")
        .split("/")
        .map((part) => part.trim())
        .filter(Boolean);
    const number = (key: string) => {
      const value = Number(entries.get(key) ?? "");
      if (!Number.isSafeInteger(value) || value <= 0) throw this.unclear(NO_END);
      return value;
    };
    const filters = names("Filter").map((filter) => FILTERS[filter] ?? filter);
    if (!filters.every((filter) => KNOWN_FILTERS.has(filter))) throw this.unclear(NO_END);
    const isMask = entries.get("ImageMask") === "true";
    // pdf.js draws nothing behind a mask that it cannot unpack, or behind a layer that it does not know.
    if (entries.has("OC") || (isMask && filters.some((filter) => CLOSED_FILTERS.has(filter)))) throw this.unclear(NOT_CHECKED);
    const [space = ""] = names("ColorSpace");
    const isList = entries.get("ColorSpace")?.startsWith("[");
    const indexed = isList && (space === "I" || space === "Indexed");
    const channels = isMask || indexed ? 1 : isList ? undefined : (CHANNELS[space] ?? this.content.channelsOf(space));
    if (!channels) throw this.unclear(NO_END);
    const settings = entries.get("DecodeParms") ?? "";
    const setting = (key: string, fallback: number) => {
      const at = settings.indexOf(`/${key} `);
      return at < 0 ? fallback : Number.parseInt(settings.slice(at + key.length + 2), 10);
    };
    // Each row of a PNG filter has one byte more.
    const row = Math.ceil((number("Width") * channels * (isMask ? 1 : number("BitsPerComponent"))) / 8);
    return {
      filters,
      size: number("Height") * (row + (setting("Predictor", 1) >= 10 ? 1 : 0)),
      early: setting("EarlyChange", 1) !== 0,
    };
  }
}

/** Reads the content of a page. Refuses it with `PAGE_UNCLEAR` when it is not certain what it leaves open. */
export const openEnd = (content: PageContent, pace: Pace): Promise<OpenEnd> => new Reader(content).read(pace);
