import type { Pace } from "./source";

/** What the content of a page leaves open at its end. New content behind it would get all of this as well. */
export type OpenEnd = {
  /** Graphics states that were saved and not restored: `q` without `Q`. */
  states: number;
  /** A text that was begun and not ended: `BT` without `ET`. */
  text: boolean;
  /** Marked content that was not ended: `BDC` without `EMC`. It can belong to a layer that is not shown. */
  marks: number;
  /** Positions of each `Q` that restores nothing. Readers skip them. */
  strayRestores: number[];
};

const code = (char: string) => char.charCodeAt(0);
const [SPACE, DELIMITER, NUMERIC, LETTER] = [0, 1, 2, 3];
/** The kind of each byte. */
const KINDS = new Uint8Array(256).fill(LETTER);
for (const char of "\0\t\n\f\r ") KINDS[code(char)] = SPACE;
for (const char of "()<>[]{}/%") KINDS[code(char)] = DELIMITER;
for (const char of "0123456789+-.") KINDS[code(char)] = NUMERIC;
const OPEN = code("(");
const CLOSE = code(")");
const LESS = code("<");
const GREATER = code(">");

/** Finds the end of a picture inside the content. Its bytes can be anything, also `EI` or `Q`. */
const endOfPicture = (bytes: Uint8Array, start: number, dictionary: string): number => {
  let at = start;
  // Letters of packed text can look like the end mark, but such a text has an end mark of its own.
  const packed = /\/(?:F|Filter)\s*\[?\s*\/(A85|ASCII85Decode|AHx|ASCIIHexDecode)\b/.exec(dictionary)?.[1];
  if (packed) at = bytes.indexOf(GREATER, at);
  while (at >= 0) {
    at = bytes.indexOf(code("E"), at);
    if (at < 0) return -1;
    if (bytes[at + 1] === code("I") && (at + 2 === bytes.length || KINDS[bytes[at + 2]!] === SPACE)) {
      // Behind the end mark stands readable text again.
      const next = bytes.subarray(at + 3, at + 18);
      if (next.every((byte) => (byte >= 32 && byte < 127) || KINDS[byte] === SPACE)) return at + 2;
    }
    at++;
  }
  return -1;
};

/** Reads the content of a page. Gives undefined when it ends inside a text, a list or a picture. */
export const openEnd = async (bytes: Uint8Array, pace: Pace): Promise<OpenEnd | undefined> => {
  const end: OpenEnd = { states: 0, text: false, marks: 0, strayRestores: [] };
  const { length } = bytes;
  let lists = 0;
  let picture = -1;
  let next = 0;
  for (let at = 0; at < length; ) {
    if (at >= next) {
      next = at + 256 * 1024;
      if (pace.due) await pace.pause();
    }
    const byte = bytes[at]!;
    const kind = KINDS[byte]!;
    if (kind === SPACE || kind === NUMERIC) at++;
    else if (byte === code("%")) {
      while (at < length && bytes[at] !== 10 && bytes[at] !== 13) at++;
    } else if (byte === code("/")) {
      at++;
      while (at < length && KINDS[bytes[at]!]! >= NUMERIC) at++;
    } else if (byte === OPEN) {
      let depth = 0;
      do {
        if (bytes[at] === code("\\")) at++;
        else if (bytes[at] === OPEN) depth++;
        else if (bytes[at] === CLOSE) depth--;
        at++;
      } while (depth > 0 && at < length);
      if (depth > 0) return undefined;
    } else if (byte === LESS && bytes[at + 1] !== LESS) {
      at = bytes.indexOf(GREATER, at) + 1;
      if (at === 0) return undefined;
    } else if (kind === DELIMITER) {
      if (byte === code("[") || byte === LESS) lists++;
      if ((byte === code("]") || (byte === GREATER && bytes[at + 1] === GREATER)) && lists > 0) lists--;
      at += byte === LESS || (byte === GREATER && bytes[at + 1] === GREATER) ? 2 : 1;
    } else {
      const start = at;
      while (at < length && KINDS[bytes[at]!]! >= NUMERIC) at++;
      if (lists > 0 || at - start > 3) continue;
      if (at - start === 1) {
        if (byte === code("q")) end.states++;
        else if (byte === code("Q") && end.states > 0) end.states--;
        else if (byte === code("Q")) end.strayRestores.push(start);
        continue;
      }
      const word = String.fromCharCode(...bytes.subarray(start, at));
      if (word === "BT") end.text = true;
      else if (word === "ET") end.text = false;
      else if (word === "BMC" || word === "BDC") end.marks++;
      else if (word === "EMC") end.marks = Math.max(0, end.marks - 1);
      else if (word === "BI") picture = at;
      else if (word === "ID" && picture >= 0) {
        at = endOfPicture(bytes, at + 1, String.fromCharCode(...bytes.subarray(picture, Math.min(start, picture + 4096))));
        if (at < 0) return undefined;
        picture = -1;
      }
    }
  }
  return lists > 0 ? undefined : end;
};
