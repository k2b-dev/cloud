export type ImageSize = { width: number; height: number };

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** Whether the camera's note says the picture is shown turned by a quarter, which swaps its sides. */
const turned = (view: DataView, exif: number, end: number): boolean => {
  const tiff = exif + 6;
  if (tiff + 8 > end) return false;
  const little = view.getUint16(tiff) === 0x4949;
  const entries = tiff + view.getUint32(tiff + 4, little);
  if (entries + 2 > end) return false;
  const count = view.getUint16(entries, little);
  for (let entry = entries + 2; entry + 12 <= Math.min(end, entries + 2 + count * 12); entry += 12)
    if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) >= 5;
  return false;
};

const jpegSize = (bytes: Uint8Array, view: DataView): ImageSize | null => {
  let quarter = false;
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = view.getUint16(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [view.getUint16(at + 5), view.getUint16(at + 7)];
      return quarter ? { width: height, height: width } : { width, height };
    }
    if (marker === 0xe1 && ascii(bytes, at + 4, at + 8) === "Exif") quarter = turned(view, at + 4, Math.min(bytes.length, at + 2 + length));
    at += 2 + length;
  }
  return null;
};

const webpSize = (bytes: Uint8Array, view: DataView): ImageSize | null => {
  const kind = ascii(bytes, 12, 16);
  if (kind === "VP8 ") return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  if (kind === "VP8L") {
    const packed = view.getUint32(21, true);
    return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 };
  }
  // Three bytes for each side, less one.
  if (kind === "VP8X") return { width: (view.getUint32(24, true) & 0xffffff) + 1, height: (view.getUint32(26, true) >>> 8) + 1 };
  return null;
};

/** The size of a PNG, GIF, WebP or JPEG as a browser shows it, from the file's first bytes; null for anything else. */
export const readImageSize = (bytes: Uint8Array): ImageSize | null => {
  if (bytes.length < 30) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: ImageSize | null = null;
  if (ascii(bytes, 1, 4) === "PNG") size = { width: view.getUint32(16), height: view.getUint32(20) };
  else if (ascii(bytes, 0, 3) === "GIF") size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  else if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") size = webpSize(bytes, view);
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) size = jpegSize(bytes, view);
  return size && size.width > 0 && size.height > 0 ? size : null;
};
