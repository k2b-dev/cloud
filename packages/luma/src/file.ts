/** What the bytes of a file say about the picture in it. The name and the type of a file can be wrong; its bytes cannot. */
export type FoundPicture = {
  type: string;
  /** Whether nothing is missing. Browsers differ here: one refuses a cut file, one shows half of it, one shows nothing. */
  complete: boolean;
  /** Pixels according to the header, where this module reads it anyway. */
  pixels?: number;
};

const text = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length));
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Follows the segments of a JPEG file to its end marker. A cut file has none, even if it contains a complete small preview. */
const readJpeg = (bytes: Uint8Array): FoundPicture => {
  const view = viewOf(bytes);
  let pixels: number | undefined;
  let hasImage = false;
  const found = (complete: boolean): FoundPicture => ({ type: "image/jpeg", complete, pixels });
  let at = 2;
  while (true) {
    // In image data, FF 00 stands for the value FF and FF D0 to FF D7 are restart marks. Both belong to the data.
    at = bytes.indexOf(0xff, at);
    if (at < 0) return found(false);
    const marker = bytes[at + 1];
    if (marker === undefined) return found(false);
    if (marker === 0xff) {
      at++;
      continue;
    }
    at += 2;
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (marker === 0xd9) return found(hasImage);
    if (at + 7 > bytes.length) return found(false);
    // C0 to CF start a frame, except for C4, C8 and CC.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) pixels = view.getUint16(at + 3) * view.getUint16(at + 5);
    if (marker === 0xda) hasImage = true;
    at += view.getUint16(at);
  }
};

const crcTable = /* @__PURE__ */ Uint32Array.from({ length: 256 }, (_, value) => {
  let rest = value;
  for (let bit = 0; bit < 8; bit++) rest = rest & 1 ? (rest >>> 1) ^ 0xedb88320 : rest >>> 1;
  return rest;
});
const crc32 = (bytes: Uint8Array): number => {
  let sum = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) sum = crcTable[(sum ^ bytes[index]!) & 255]! ^ (sum >>> 8);
  return ~sum >>> 0;
};

/** Every part of a PNG file has a length and a checksum. Parts with a small first letter are extras that may be broken. */
const readPng = (bytes: Uint8Array): FoundPicture => {
  const view = viewOf(bytes);
  const pixels = bytes.length >= 24 ? view.getUint32(16) * view.getUint32(20) : undefined;
  let hasImage = false;
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const end = at + 8 + length;
    const name = text(bytes, at + 4, 4);
    if (end + 4 > bytes.length) break;
    if (name < "a" && view.getUint32(end) !== crc32(bytes.subarray(at + 4, end))) break;
    if (name === "IDAT") hasImage = true;
    if (name === "IEND") return { type: "image/png", complete: hasImage, pixels };
    at = end + 4;
  }
  return { type: "image/png", complete: false, pixels };
};

/** Complete once the first frame is, because that is the one an editor shows. */
const readGif = (bytes: Uint8Array): FoundPicture => {
  const found = (complete: boolean): FoundPicture => ({ type: "image/gif", complete });
  const colors = (flags: number) => (flags & 128 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  const skipBlocks = (at: number) => {
    while (at < bytes.length && bytes[at] !== 0) at += (bytes[at] ?? 0) + 1;
    return at + 1;
  };
  let at = 13 + colors(bytes[10] ?? 0);
  while (at < bytes.length) {
    if (bytes[at] === 0x2c) return found(skipBlocks(at + 11 + colors(bytes[at + 9] ?? 0)) <= bytes.length);
    if (bytes[at] !== 0x21) return found(false);
    at = skipBlocks(at + 2);
  }
  return found(false);
};

/** AVIF and HEIC consist of boxes that carry their length. A length of 0 reaches to the end of the file. */
const boxesFit = (bytes: Uint8Array): boolean => {
  const view = viewOf(bytes);
  let at = 0;
  while (at + 8 <= bytes.length) {
    const short = view.getUint32(at);
    if (short === 0) return true;
    if (short === 1 && at + 16 > bytes.length) return false;
    const length = short === 1 ? Number(view.getBigUint64(at + 8)) : short;
    if (length < 8) return false;
    at += length;
  }
  return at === bytes.length;
};

const startsWith = (bytes: Uint8Array, ...start: number[]) => start.every((value, index) => bytes[index] === value);

/** Recognizes a picture by its first bytes and checks that it is complete, or finds nothing. */
export const findPicture = (bytes: Uint8Array): FoundPicture | undefined => {
  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return readJpeg(bytes);
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return readPng(bytes);
  if (text(bytes, 0, 4) === "GIF8") return readGif(bytes);
  if (text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 4) === "WEBP")
    return { type: "image/webp", complete: viewOf(bytes).getUint32(4, true) + 8 <= bytes.length };
  if (text(bytes, 4, 4) === "ftyp") {
    const brands = text(bytes, 8, Math.min(viewOf(bytes).getUint32(0), 256) - 8);
    if (/avi[fs]/.test(brands)) return { type: "image/avif", complete: boxesFit(bytes) };
    if (/hei[cxms]|hev[cxms]|mif1|msf1/.test(brands)) return { type: "image/heic", complete: boxesFit(bytes) };
    return undefined;
  }
  // No browser needs help with these: it refuses a broken one or gives an empty picture, which `openPhoto` notices.
  if (startsWith(bytes, 0x42, 0x4d)) return { type: "image/bmp", complete: true };
  if (startsWith(bytes, 0x49, 0x49, 0x2a, 0) || startsWith(bytes, 0x4d, 0x4d, 0, 0x2a)) return { type: "image/tiff", complete: true };
  if (startsWith(bytes, 0xff, 0x0a) || text(bytes, 4, 4) === "JXL ") return { type: "image/jxl", complete: true };
  return undefined;
};
