import { readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const fixture = (name: string) => new Uint8Array(readFileSync(join(import.meta.dir, "fixtures", name)));
/** 1600 × 1067 pixels with fine detail like a camera picture, calculated by `fixtures/photo.ts`. */
export const photo = fixture("photo.jpg");
/** 1600 × 1067 pixels, transparent around the logo, with a half transparent square. */
export const logo = fixture("logo.png");
/** 160 × 120 pixels of the test pattern `testsrc2` of FFmpeg. */
export const avif = fixture("picture.avif");

/** Made-up picture files with exactly the parts a test needs. Nothing here comes from a real camera or a real place. */
const ascii = (text: string) => new TextEncoder().encode(text);
const joined = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const u32 = (value: number) => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

export const camera = { make: "Madeup Optics", model: "Testcam 9000" };
const place = { latitude: [11, 22, 33], longitude: [44, 55, 6] };

/** The TIFF block of EXIF data: orientation, maker, model and a position. */
export const exif = (orientation = 1): Uint8Array => {
  type Entry = { tag: number; type: number; count: number; data: Uint8Array };
  const text = (tag: number, value: string): Entry => ({ tag, type: 2, count: value.length + 1, data: ascii(`${value}\0`) });
  const short = (tag: number, value: number): Entry => ({ tag, type: 3, count: 1, data: new Uint8Array([value, 0, 0, 0]) });
  const long = (tag: number, value: number): Entry => ({ tag, type: 4, count: 1, data: u32(value).toReversed() });
  const degrees = (tag: number, values: number[]): Entry => ({
    tag,
    type: 5,
    count: values.length,
    data: joined(...values.flatMap((value) => [u32(value).toReversed(), u32(1).toReversed()])),
  });
  const directory = (entries: Entry[], start: number) => {
    const head = new Uint8Array(2 + entries.length * 12 + 4);
    const view = new DataView(head.buffer);
    view.setUint16(0, entries.length, true);
    const values: Uint8Array[] = [];
    let offset = start + head.length;
    for (const [index, { tag, type, count, data }] of entries.entries()) {
      const at = 2 + index * 12;
      view.setUint16(at, tag, true);
      view.setUint16(at + 2, type, true);
      view.setUint32(at + 4, count, true);
      if (data.length <= 4) head.set(data, at + 8);
      else {
        view.setUint32(at + 8, offset, true);
        const padded = new Uint8Array(data.length + (data.length % 2));
        padded.set(data);
        values.push(padded);
        offset += padded.length;
      }
    }
    return joined(head, ...values);
  };
  const main = (gps: number) =>
    directory([text(0x010f, camera.make), text(0x0110, camera.model), short(0x0112, orientation), long(0x8825, gps)], 8);
  const gpsStart = 8 + main(0).length;
  const gps = directory([text(1, "N"), degrees(2, place.latitude), text(3, "E"), degrees(4, place.longitude)], gpsStart);
  return joined(ascii("II"), new Uint8Array([42, 0, 8, 0, 0, 0]), main(gpsStart), gps);
};

/** Puts EXIF data into a JPEG file, directly after its first marker as a camera does. */
export const jpegWithExif = (jpeg: Uint8Array, orientation = 1): Uint8Array => {
  const body = joined(ascii("Exif\0\0"), exif(orientation));
  return joined(jpeg.subarray(0, 2), new Uint8Array([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body, jpeg.subarray(2));
};

/** A color profile for Display P3, from the published primaries and the sRGB curve. */
const displayP3 = (): Uint8Array => {
  const s15 = (value: number) => u32(Math.round(value * 65536) >>> 0);
  const xyz = (x: number, y: number, z: number) => joined(ascii("XYZ "), u32(0), s15(x), s15(y), s15(z));
  const words = (text: string) => {
    const wide = new Uint8Array(text.length * 2);
    for (const [index, char] of [...text].entries()) wide[index * 2 + 1] = char.charCodeAt(0);
    const body = joined(ascii("mluc"), u32(0), u32(1), u32(12), ascii("enUS"), u32(wide.length), u32(28), wide);
    return joined(body, new Uint8Array((4 - (body.length % 4)) % 4));
  };
  const curve = joined(
    ascii("para"),
    u32(0),
    new Uint8Array([0, 3, 0, 0]),
    ...[2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045].map(s15),
  );
  const tags: [string, Uint8Array][] = [
    ["desc", words("Display P3")],
    ["cprt", words("Public domain")],
    ["wtpt", xyz(0.9642, 1, 0.8249)],
    ["rXYZ", xyz(0.51512, 0.2412, -0.00105)],
    ["gXYZ", xyz(0.29198, 0.69225, 0.04189)],
    ["bXYZ", xyz(0.1571, 0.06657, 0.78407)],
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];
  let offset = 128 + 4 + tags.length * 12;
  const table = [u32(tags.length)];
  for (const [name, data] of tags) {
    table.push(ascii(name), u32(offset), u32(data.length));
    offset += data.length;
  }
  const header = new Uint8Array(128);
  header.set(u32(offset), 0);
  header.set([4, 0x30, 0, 0], 8);
  header.set(ascii("mntrRGB XYZ "), 12);
  header.set([7, 230, 0, 1, 0, 1], 24);
  header.set(ascii("acsp"), 36);
  header.set(joined(s15(0.9642), s15(1), s15(0.8249)), 68);
  return joined(header, ...table, ...tags.map(([, data]) => data));
};

type Pixel = readonly [red: number, green: number, blue: number, alpha: number];

/** A PNG file whose pixels come from a function of their position. */
export const png = (
  width: number,
  height: number,
  pixel: (x: number, y: number) => Pixel,
  { wide = false, exif: withExif = false } = {},
): Uint8Array => {
  const rows = new Uint8Array(height * (1 + width * 4));
  for (let y = 0, at = 0; y < height; y++) {
    at++;
    for (let x = 0; x < width; x++, at += 4) rows.set(pixel(x, y), at);
  }
  const chunk = (name: string, data: Uint8Array) => {
    const body = joined(ascii(name), data);
    return joined(u32(data.length), body, u32(crc32(body)));
  };
  return joined(
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", joined(u32(width), u32(height), new Uint8Array([8, 6, 0, 0, 0]))),
    ...(wide ? [chunk("iCCP", joined(ascii("Display P3\0\0"), deflateSync(displayP3())))] : []),
    ...(withExif ? [chunk("eXIf", exif()), chunk("tEXt", ascii(`Comment\0${camera.make}`))] : []),
    chunk("IDAT", deflateSync(rows, { level: 1 })),
    chunk("IEND", new Uint8Array(0)),
  );
};

/** Adds EXIF data to a WebP file, which needs the extended header for it. */
export const webpWithExif = (webp: Uint8Array, width: number, height: number): Uint8Array => {
  const chunk = (name: string, data: Uint8Array) =>
    joined(ascii(name), u32(data.length).toReversed(), data, new Uint8Array(data.length % 2));
  const size = (value: number) => [(value - 1) & 255, ((value - 1) >> 8) & 255, ((value - 1) >> 16) & 255];
  const old = webp.subarray(12);
  // The browser may have written the extended header already; its flags sit in the first byte of the chunk.
  const extended = new TextDecoder().decode(old.subarray(0, 4)) === "VP8X";
  const header = extended
    ? new Uint8Array(old.subarray(0, 18))
    : chunk("VP8X", new Uint8Array([0, 0, 0, 0, ...size(width), ...size(height)]));
  header[8] = (header[8] ?? 0) | 8;
  const body = joined(ascii("WEBP"), header, extended ? old.subarray(18) : old, chunk("EXIF", exif()));
  return joined(ascii("RIFF"), u32(body.length).toReversed(), body);
};

/** Two pixels, one red and one transparent, in a format that no browser saves. */
export const gif = joined(
  ascii("GIF89a"),
  new Uint8Array([2, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 0]),
  new Uint8Array([0x21, 0xf9, 4, 1, 0, 0, 1, 0]),
  new Uint8Array([0x2c, 0, 0, 0, 0, 2, 0, 1, 0, 0, 2, 2, 0x44, 0x0a, 0, 0x3b]),
);

/** A gray BMP file without compression. */
export const bmp = (width: number, height: number): Uint8Array => {
  const row = Math.ceil((width * 3) / 4) * 4;
  const bytes = new Uint8Array(54 + row * height).fill(120, 54);
  const view = new DataView(bytes.buffer);
  bytes.set(ascii("BM"));
  for (const [at, value] of [
    [2, bytes.length],
    [10, 54],
    [14, 40],
    [18, width],
    [22, height],
    // One layer with 24 bits for each pixel.
    [26, 1 + (24 << 16)],
  ] as const)
    view.setUint32(at, value, true);
  return bytes;
};

/** The outline of an AVIF or HEIC file without a picture in it. */
export const boxes = (brand: "avif" | "heic"): Uint8Array =>
  joined(u32(20), ascii(`ftyp${brand}`), u32(0), ascii(brand), u32(108), ascii("mdat"), new Uint8Array(100));

/** 900 megapixels with one bit each, which makes a small file that no browser can open. */
export const huge = (): Uint8Array => {
  const size = 30_000;
  const chunk = (name: string, data: Uint8Array) => joined(u32(data.length), ascii(name), data, u32(crc32(joined(ascii(name), data))));
  return joined(
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", joined(u32(size), u32(size), new Uint8Array([1, 0, 0, 0, 0]))),
    chunk("IDAT", deflateSync(new Uint8Array(size * (1 + size / 8)), { level: 1 })),
    chunk("IEND", new Uint8Array(0)),
  );
};
