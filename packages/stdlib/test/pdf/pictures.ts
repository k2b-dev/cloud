import { deflateSync } from "node:zlib";
import { concat, latin1 } from "./raw-pdf";

/**
 * Writes PNG and JPEG files byte by byte, with an obvious top and bottom: red | green above blue | yellow. No picture
 * library is used, so that every kind of file can be made, also those that such a library never writes.
 */

export type Color = readonly [red: number, green: number, blue: number];
/** Top left, top right, bottom left, bottom right. */
export const QUARTERS: readonly Color[] = [
  [220, 30, 30],
  [30, 160, 60],
  [30, 60, 220],
  [240, 210, 40],
];
export const GRAYS = [0, 85, 170, 255] as const;
const quarterAt = (x: number, y: number, width: number, height: number) => (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
/** The middle of the picture, where pictures with transparency cover nothing. */
const inHole = (x: number, y: number, width: number, height: number) =>
  Math.abs(x + 0.5 - width / 2) < width / 8 && Math.abs(y + 0.5 - height / 2) < height / 8;

const u16 = (value: number) => [(value >> 8) & 255, value & 255];
const u32 = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];

/** What a camera or a program writes about a picture (Exif). `turn` says how it was held, from 1 to 8. */
const exif = (turn: number, little: boolean) => {
  const number = (value: number, size: number) => {
    const bytes = u32(value).slice(4 - size);
    return little ? bytes.reverse() : bytes;
  };
  return [
    ...latin1(little ? "II" : "MM"),
    ...number(42, 2),
    ...number(8, 4),
    ...number(2, 2),
    // The maker of the camera, then how it was held.
    ...[...number(0x010f, 2), ...number(2, 2), ...number(4, 4), ...latin1("Cam\0")],
    ...[...number(0x0112, 2), ...number(3, 2), ...number(1, 4), ...number(turn, 2), 0, 0],
    ...number(0, 4),
  ];
};

export type PngOptions = {
  width?: number;
  height?: number;
  /** 0 gray, 2 colors, 3 a list of colors, 4 gray with transparency, 6 colors with transparency. */
  kind?: 0 | 2 | 3 | 4 | 6;
  depth?: 1 | 2 | 4 | 8 | 16;
  interlaced?: boolean;
  /** Kinds 0, 2 and 3: the first color covers nothing (`tRNS`). In kind 3 the second color covers half. */
  clear?: boolean;
  profile?: Uint8Array;
  /** How the picture was held when it was taken, from 1 to 8. */
  turn?: number;
  /** The last byte of its number comes first. */
  little?: boolean;
};
export const chunk = (type: string, data: Uint8Array | readonly number[]) => {
  const body = concat([latin1(type), Uint8Array.from(data)]);
  return concat([Uint8Array.from(u32(data.length)), body, Uint8Array.from(u32(Bun.hash.crc32(body)))]);
};
export const PNG_START = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

export const png = (options: PngOptions = {}) => {
  const { width = 40, height = 24, kind = 6, depth = 8, interlaced = false, clear = false, profile, turn, little = false } = options;
  const most = 2 ** depth - 1;
  const scale = (value: number) => Math.round((value / 255) * most);
  const numbers = (x: number, y: number): number[] => {
    const quarter = quarterAt(x, y, width, height);
    const cover = inHole(x, y, width, height) ? 0 : most;
    const gray = scale(depth === 1 ? [0, 255, 255, 0][quarter]! : GRAYS[quarter]!);
    if (kind === 0) return [gray];
    if (kind === 3) return [depth === 1 ? quarter % 2 : quarter];
    if (kind === 4) return [gray, cover];
    const color = QUARTERS[quarter]!.map(scale);
    return kind === 2 ? color : [...color, cover];
  };
  const dots = numbers(0, 0).length;
  const step = Math.max(1, (dots * depth) >> 3);
  const rows: number[] = [];
  for (const [left, top, across, down] of interlaced ? PASSES : [[0, 0, 1, 1] as const]) {
    let above: number[] = [];
    for (let y = top, row = 0; y < height && left < width; y += down, row++) {
      const bytes: number[] = [];
      let [value, bits] = [0, 0];
      for (let x = left; x < width; x += across)
        for (const number of numbers(x, y)) {
          if (depth === 16) bytes.push(...u16(number));
          else {
            value = (value << depth) | number;
            bits += depth;
            if (bits === 8) {
              bytes.push(value);
              [value, bits] = [0, 0];
            }
          }
        }
      if (bits > 0) bytes.push(value << (8 - bits));
      // Every filter that a PNG knows, one after the other.
      const filter = row % 5;
      rows.push(filter);
      for (const [i, byte] of bytes.entries()) {
        const [a, b, c] = [bytes[i - step] ?? 0, above[i] ?? 0, above[i - step] ?? 0];
        const near = a + b - c;
        const [pa, pb, pc] = [Math.abs(near - a), Math.abs(near - b), Math.abs(near - c)];
        const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
        rows.push((byte - guess) & 255);
      }
      above = bytes;
    }
  }
  const packed = new Uint8Array(deflateSync(Uint8Array.from(rows)));
  const half = packed.length >> 1;
  return concat([
    PNG_START,
    chunk("IHDR", [...u32(width), ...u32(height), depth, kind, 0, 0, interlaced ? 1 : 0]),
    ...(profile ? [chunk("iCCP", concat([latin1("made up\0\0"), new Uint8Array(deflateSync(profile))]))] : []),
    ...(turn === undefined ? [] : [chunk("eXIf", exif(turn, little))]),
    ...(kind === 3 ? [chunk("PLTE", (depth === 1 ? QUARTERS.slice(0, 2) : QUARTERS).flat())] : []),
    ...(clear ? [chunk("tRNS", kind === 3 ? [0, 128] : numbers(0, 0).flatMap(u16))] : []),
    chunk("IDAT", packed.subarray(0, half)),
    chunk("IDAT", packed.subarray(half)),
    chunk("IEND", []),
  ]);
};

export type JpegOptions = {
  width?: number;
  height?: number;
  colors?: "gray" | "usual" | "rgb by name" | "rgb by Adobe" | "cmyk" | "cmyk by Adobe" | "ycck";
  progressive?: boolean;
  /** The number that a camera writes when it was turned, from 1 to 8. */
  turn?: number;
  /** The camera writes its numbers with the last byte first. */
  little?: boolean;
  profile?: Uint8Array;
  /** Restart marks between the squares of dots. */
  restarts?: boolean;
};
const segment = (marker: number, data: Uint8Array | readonly number[]) =>
  concat([Uint8Array.of(0xff, marker, ...u16(data.length + 2)), Uint8Array.from(data)]);
const luma = ([r, g, b]: Color): number[] => [
  0.299 * r + 0.587 * g + 0.114 * b,
  128 - 0.168736 * r - 0.331264 * g + 0.5 * b,
  128 + 0.5 * r - 0.418688 * g - 0.081312 * b,
];
const inverse = (color: Color): Color => [255 - color[0], 255 - color[1], 255 - color[2]];
const CHANNELS: Record<
  NonNullable<JpegOptions["colors"]>,
  { of: (color: Color, quarter: number) => number[]; adobe?: number; ids: readonly number[] }
> = {
  gray: { of: (_, quarter) => [GRAYS[quarter]!], ids: [1] },
  usual: { of: luma, ids: [1, 2, 3] },
  "rgb by name": { of: (color) => [...color], ids: [82, 71, 66] },
  "rgb by Adobe": { of: (color) => [...color], adobe: 0, ids: [1, 2, 3] },
  cmyk: { of: (color) => [...inverse(color), 0], ids: [1, 2, 3, 4] },
  // Programs of Adobe store 255 for no ink.
  "cmyk by Adobe": { of: (color) => [...color, 255], adobe: 0, ids: [1, 2, 3, 4] },
  ycck: { of: (color) => [...luma(inverse(color)), 255], adobe: 2, ids: [1, 2, 3, 4] },
};
/** Every square of 8 x 8 dots has one color, so each needs only its mean value and no other number. */
export const jpeg = (options: JpegOptions = {}) => {
  const { width = 40, height = 24, colors = "usual", progressive = false, turn, little = false, profile, restarts = false } = options;
  const { of: channels, adobe, ids } = CHANNELS[colors];
  const bits: number[] = [];
  const dots: number[] = [];
  const flush = () => {
    while (bits.length % 8) bits.push(1);
    for (let i = 0; i < bits.length; i += 8) {
      const byte = bits.slice(i, i + 8).reduce((sum, bit) => sum * 2 + bit, 0);
      dots.push(byte, ...(byte === 255 ? [0] : []));
    }
    bits.length = 0;
  };
  const write = (value: number, size: number) => {
    for (let bit = size - 1; bit >= 0; bit--) bits.push((value >> bit) & 1);
  };
  let last = ids.map(() => 0);
  let square = 0;
  for (let y = 0; y < height; y += 8)
    for (let x = 0; x < width; x += 8) {
      if (restarts && square > 0) {
        flush();
        dots.push(0xff, 0xd0 + ((square - 1) % 8));
        last = ids.map(() => 0);
      }
      square++;
      const quarter = quarterAt(x, y, width, height);
      for (const [i, channel] of channels(QUARTERS[quarter]!, quarter).entries()) {
        const value = Math.min(255, Math.max(0, Math.round(channel))) - 128;
        const change = value - last[i]!;
        last[i] = value;
        const size = change === 0 ? 0 : Math.floor(Math.log2(Math.abs(change))) + 1;
        write(size, 4);
        write(change > 0 ? change : change + 2 ** size - 1, size);
        if (!progressive) write(0, 1);
      }
    }
  flush();
  return concat([
    Uint8Array.of(0xff, 0xd8),
    ...(adobe === undefined && colors !== "rgb by name" ? [segment(0xe0, [...latin1("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0])] : []),
    ...(turn === undefined ? [] : [segment(0xe1, [...latin1("Exif\0\0"), ...exif(turn, little)])]),
    ...(profile ? [segment(0xe2, concat([latin1("ICC_PROFILE\0"), Uint8Array.of(1, 1), profile]))] : []),
    ...(adobe === undefined ? [] : [segment(0xee, [...latin1("Adobe"), 0, 100, 0, 0, 0, 0, adobe])]),
    segment(0xfe, latin1("a comment")),
    segment(0xdb, [0, ...Array.from({ length: 64 }, () => 8)]),
    segment(progressive ? 0xc2 : 0xc0, [8, ...u16(height), ...u16(width), ids.length, ...ids.flatMap((id) => [id, 0x11, 0])]),
    segment(0xc4, [0x00, 0, 0, 0, 9, ...Array.from({ length: 12 }, () => 0), 0, 1, 2, 3, 4, 5, 6, 7, 8]),
    segment(0xc4, [0x10, 1, ...Array.from({ length: 15 }, () => 0), 0]),
    ...(restarts ? [segment(0xdd, u16(1))] : []),
    segment(0xda, [ids.length, ...ids.flatMap((id) => [id, 0]), 0, progressive ? 0 : 63, 0]),
    Uint8Array.from(dots),
    Uint8Array.of(0xff, 0xd9),
  ]);
};

/** A small color profile in which red and green are exchanged, so that nobody can overlook it. */
export const swappedProfile = () => {
  const fixed = (value: number) => u32(Math.round(value * 65536));
  const xyz = (x: number, y: number, z: number) => [...latin1("XYZ \0\0\0\0"), ...fixed(x), ...fixed(y), ...fixed(z)];
  const curve = [...latin1("curv\0\0\0\0"), 0, 0, 0, 1, 2, 51, 0, 0];
  const tags: [string, number[]][] = [
    ["desc", [...latin1("desc\0\0\0\0"), ...u32(5), ...latin1("swap\0"), ...Array.from({ length: 79 }, () => 0)]],
    ["cprt", [...latin1("text\0\0\0\0none")]],
    ["wtpt", xyz(0.9642, 1, 0.8249)],
    ["rXYZ", xyz(0.3851, 0.7169, 0.0971)],
    ["gXYZ", xyz(0.4361, 0.2225, 0.0139)],
    ["bXYZ", xyz(0.1431, 0.0606, 0.7139)],
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];
  let offset = 128 + 4 + tags.length * 12;
  const list: number[] = [];
  const body: number[] = [];
  for (const [name, data] of tags) {
    const filled = [...data, ...Array.from({ length: (4 - (data.length % 4)) % 4 }, () => 0)];
    list.push(...latin1(name), ...u32(offset), ...u32(data.length));
    body.push(...filled);
    offset += filled.length;
  }
  const header = new Uint8Array(128);
  header.set(u32(offset), 0);
  header.set([2, 16, 0, 0], 8);
  header.set(latin1("mntrRGB XYZ "), 12);
  header.set(latin1("acsp"), 36);
  header.set([...fixed(0.9642), ...fixed(1), ...fixed(0.8249)], 68);
  return concat([header, Uint8Array.from([...u32(tags.length), ...list, ...body])]);
};
