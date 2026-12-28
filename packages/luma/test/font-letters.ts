import { brotliDecompressSync } from "node:zlib";

/** The parts of a WOFF2 file that have a number instead of a name, up to the one that says which letters there are. */
const cmap = 0;
/** These two parts are stored in another form unless their version is 3, and only then have a second length. */
const transformed = [10, 11];

/** Every character that a WOFF2 font has a shape for. */
export const lettersOf = (file: Uint8Array): Set<number> => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let at = 48;
  const length = () => {
    let value = 0;
    for (;;) {
      const byte = view.getUint8(at++);
      value = value * 128 + (byte & 127);
      if (byte < 128) return value;
    }
  };
  let start = 0;
  let found = -1;
  for (let table = 0; table < view.getUint16(12); table++) {
    const flags = view.getUint8(at++);
    const name = flags & 63;
    if (name === 63) at += 4;
    const original = length();
    const version = flags >> 6;
    const stored = (transformed.includes(name) ? version !== 3 : version !== 0) ? length() : original;
    if (name === cmap) found = start;
    start += stored;
  }
  const fonts = brotliDecompressSync(file.subarray(at, at + view.getUint32(20)));
  const table = new DataView(fonts.buffer, fonts.byteOffset + found);
  const letters = new Set<number>();
  for (let record = 0; record < table.getUint16(2); record++) {
    const map = table.getUint32(4 + record * 8 + 4);
    if (table.getUint16(map) === 4) {
      const segments = table.getUint16(map + 6);
      for (let segment = 0; segment < segments; segment += 2) {
        const end = table.getUint16(map + 14 + segment);
        const from = table.getUint16(map + 16 + segments + segment);
        const delta = table.getUint16(map + 16 + 2 * segments + segment);
        const offsetAt = map + 16 + 3 * segments + segment;
        const offset = table.getUint16(offsetAt);
        for (let letter = from; letter <= end && letter < 0xffff; letter++) {
          const glyph = offset ? table.getUint16(offsetAt + offset + 2 * (letter - from)) : letter;
          if (glyph && (glyph + delta) % 65_536) letters.add(letter);
        }
      }
    } else if (table.getUint16(map) === 12)
      for (let group = 0; group < table.getUint32(map + 12); group++) {
        const place = map + 16 + group * 12;
        for (let letter = table.getUint32(place); letter <= table.getUint32(place + 4); letter++) letters.add(letter);
      }
  }
  return letters;
};
