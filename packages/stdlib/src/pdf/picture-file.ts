import { type PDFContext, PDFHexString, type PDFObject, PDFRawStream, type PDFRef } from "@cantoo/pdf-lib";
import { crc32 } from "../finance/zip-store";
import { MAX_DECODED, name, type Pace, paced, Refusal, unfilter, unpackerOf } from "./source";

/** A PNG or JPEG, checked and ready for a PDF. */
export type Picture = {
  /** In dots, as a person sees the picture. */
  width: number;
  height: number;
  /** Where a point of the stored dots is seen. Both count from the top left corner, from 0 to 1. */
  seen: (x: number, y: number) => [x: number, y: number];
  /** Writes the picture once. */
  write: (out: PDFContext) => PDFRef;
};

const broken = (message: string) => new Refusal("INVALID_PICTURE", message);
const cutOff = () => broken("The picture is cut off.");
const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const join = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Where a stored dot is seen, by the rotation that a camera or a program wrote into the picture (Exif). */
const TURNS: Record<number, Picture["seen"]> = {
  2: (x, y) => [1 - x, y],
  3: (x, y) => [1 - x, 1 - y],
  4: (x, y) => [x, 1 - y],
  5: (x, y) => [y, x],
  6: (x, y) => [1 - y, x],
  7: (x, y) => [1 - y, 1 - x],
  8: (x, y) => [y, 1 - x],
};
const turnOf = (exif: Uint8Array): number => {
  const view = viewOf(exif);
  const little = exif[0] === 0x49;
  if (exif.length < 8) return 1;
  const list = view.getUint32(4, little);
  for (let at = list + 2; at + 12 <= exif.length && at < list + 2 + view.getUint16(list, little) * 12; at += 12)
    if (view.getUint16(at, little) === 0x0112) return view.getUint16(at + 8, little);
  return 1;
};
/** The size and the direction of a picture as a person sees it. */
const upright = (width: number, height: number, turn: number): Pick<Picture, "width" | "height" | "seen"> => ({
  ...(turn >= 5 && turn <= 8 ? { width: height, height: width } : { width, height }),
  seen: TURNS[turn] ?? ((x, y) => [x, y]),
});

const DEVICE: Record<number, readonly [space: string, profile: string]> = {
  1: ["DeviceGray", "GRAY"],
  3: ["DeviceRGB", "RGB "],
  4: ["DeviceCMYK", "CMYK"],
};
/** The colors of the profile that the picture brings, or the usual ones when it has none that fits. */
const colorSpace = (out: PDFContext, colors: number, profile: Uint8Array | undefined): PDFObject => {
  const [device, kind] = DEVICE[colors]!;
  if (!profile || profile.length < 128 || viewOf(profile).getUint32(0) > profile.length) return name(device);
  if (latin1(profile.subarray(16, 20)) !== kind || latin1(profile.subarray(36, 40)) !== "acsp") return name(device);
  return out.obj(["ICCBased", out.register(out.flateStream(profile, { N: colors, Alternate: device }))]);
};

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** Numbers for each dot and allowed sizes of a number, by the kind of a PNG. Kind 3 has a list of colors. */
const PNG_KINDS: Record<number, { channels: number; depths: readonly number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};
/** The seven steps of an interlaced PNG: the first dot, and the way to the next one. */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
/** Largest color profile. Those for printing have up to a few MB. */
const MAX_PROFILE = 16 * 1024 * 1024;

const unpacked = async (data: Uint8Array, limit: number, out: PDFContext, pace: Pace) => {
  try {
    // Some programs write a few bytes too many.
    const unpacker = unpackerOf(PDFRawStream.of(out.obj({ Filter: "FlateDecode" }), data), limit + 1024 * 1024);
    for (let size: number | undefined = 0; size !== undefined && size < limit; size = unpacker.next()) if (pace.due) await pace.pause();
    return unpacker.bytes();
  } catch (error) {
    if (error instanceof Refusal && error.code === "ABORTED") throw error;
    throw broken("The data of the picture is damaged.");
  }
};

/** Reads one number of a row, which can be smaller or larger than a byte. */
const numberAt = (row: Uint8Array, index: number, depth: number) => {
  if (depth === 16) return row[index * 2]! * 256 + row[index * 2 + 1]!;
  const bit = index * depth;
  return (row[bit >> 3]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
};

const readPng = async (bytes: Uint8Array, scratch: PDFContext, pace: Pace): Promise<Picture> => {
  const view = viewOf(bytes);
  const chunks = new Map<string, Uint8Array>();
  const packed: Uint8Array[] = [];
  for (let at = SIGNATURE.length, type = ""; type !== "IEND"; ) {
    if (at + 12 > bytes.length) throw cutOff();
    const length = view.getUint32(at);
    if (at + 12 + length > bytes.length) throw cutOff();
    type = latin1(bytes.subarray(at + 4, at + 8));
    if (crc32(bytes.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length))
      throw broken("A part of the picture is damaged.");
    if (at === SIGNATURE.length && type !== "IHDR") throw broken("The picture does not start as a PNG does.");
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") packed.push(data);
    else if (!chunks.has(type)) chunks.set(type, data);
    at += 12 + length;
    if (pace.due) await pace.pause();
  }
  const header = chunks.get("IHDR")!;
  if (header.length !== 13) throw broken("The picture has no size.");
  const [width, height] = [viewOf(header).getUint32(0), viewOf(header).getUint32(4)];
  const [depth, kind, interlaced] = [header[8]!, header[9]!, header[12]!];
  const { channels, depths } = PNG_KINDS[kind] ?? { channels: 0, depths: [] };
  if (!width || !height || !depths.includes(depth) || header[10] !== 0 || header[11] !== 0 || interlaced > 1)
    throw broken("The picture says something impossible about itself.");
  const palette = chunks.get("PLTE") ?? new Uint8Array();
  if (kind === 3 && (palette.length === 0 || palette.length % 3 !== 0 || palette.length > 768))
    throw broken("The list of colors of the picture is damaged.");

  const bits = channels * depth;
  const step = Math.max(1, bits >> 3);
  const columns = Math.ceil((width * bits) / 8);
  const passes = (interlaced ? PASSES : [[0, 0, 1, 1] as const]).flatMap(([left, top, across, down]) => {
    const [w, h] = [Math.ceil((width - left) / across), Math.ceil((height - top) / down)];
    return w > 0 && h > 0 ? [{ left, top, across, down, w, h, columns: Math.ceil((w * bits) / 8) }] : [];
  });
  const expected = passes.reduce((sum, pass) => sum + pass.h * (pass.columns + 1), 0);
  if (expected > MAX_DECODED || (columns + 1) * height > MAX_DECODED)
    throw new Refusal("TOO_LARGE", `The picture unpacks to more than ${MAX_DECODED} bytes.`);

  /** Each row starts with the number of its filter, as in the file. */
  let rows = await unpacked(join(packed), expected, scratch, pace);
  if (rows.length < expected) throw cutOff();
  let row = 0;
  for (const pass of passes)
    for (let y = 0; y < pass.h; y++, row += pass.columns + 1) if (rows[row]! > 4) throw broken("The data of the picture is damaged.");

  if (interlaced) {
    const whole = new Uint8Array(height * (columns + 1));
    let from = 0;
    for (const { left, top, across, down, w, h, columns: own } of passes) {
      const part = await paced(unfilter(rows.subarray(from, from + h * (own + 1)), own, step), pace);
      from += h * (own + 1);
      for (let y = 0; y < h; y++) {
        const row = part.subarray(y * own, (y + 1) * own);
        const target = (top + y * down) * (columns + 1) + 1;
        for (let x = 0; x < w; x++) {
          const to = left + x * across;
          if (bits >= 8) for (let i = 0; i < step; i++) whole[target + to * step + i] = row[x * step + i]!;
          else whole[target + ((to * bits) >> 3)]! |= numberAt(row, x, bits) << (8 - bits - ((to * bits) & 7));
        }
        if (pace.due) await pace.pause();
      }
    }
    rows = whole;
  }

  /** How much each dot covers the page, as rows of their own. A PDF keeps this beside the colors. */
  let cover: { rows: Uint8Array; depth: number } | undefined;
  let colors = rows;
  const clear = chunks.get("tRNS");
  if (kind === 4 || kind === 6) {
    // A filter only compares bytes of the same meaning, so colors and cover can be taken apart as they are.
    const size = depth / 8;
    const [all, own] = [channels * size, (channels - 1) * size];
    colors = new Uint8Array(height * (width * own + 1));
    cover = { rows: new Uint8Array(height * (width * size + 1)), depth };
    let [to, toCover] = [0, 0];
    for (let y = 0; y < height; y++) {
      let from = y * (columns + 1);
      colors[to++] = cover.rows[toCover++] = rows[from++]!;
      for (let x = 0; x < width; x++, from += all) {
        for (let i = 0; i < own; i++) colors[to++] = rows[from + i]!;
        for (let i = own; i < all; i++) cover.rows[toCover++] = rows[from + i]!;
      }
      if (pace.due) await pace.pause();
    }
  } else if (clear && (kind === 3 || clear.length >= channels * 2)) {
    // Either a value for each color of the list, or the one color that covers nothing.
    const key = kind === 3 ? [] : Array.from({ length: channels }, (_, i) => viewOf(clear).getUint16(i * 2) & ((1 << depth) - 1));
    const plain = await paced(unfilter(rows, columns, step), pace);
    cover = { rows: new Uint8Array(height * (width + 1)), depth: 8 };
    for (let y = 0; y < height; y++) {
      const row = plain.subarray(y * columns, (y + 1) * columns);
      for (let x = 0; x < width; x++)
        cover.rows[y * (width + 1) + 1 + x] =
          kind === 3
            ? (clear[numberAt(row, x, depth)] ?? 255)
            : key.every((value, i) => value === numberAt(row, x * channels + i, depth))
              ? 0
              : 255;
      if (pace.due) await pace.pause();
    }
  }

  const packedProfile = chunks.get("iCCP");
  const start = packedProfile ? packedProfile.indexOf(0) + 2 : 0;
  // A picture with a damaged profile still shows, with the usual colors.
  const profile =
    packedProfile &&
    (await unpacked(packedProfile.subarray(start), MAX_PROFILE, scratch, pace).catch((error: unknown) => {
      if (error instanceof Refusal && error.code === "INVALID_PICTURE") return undefined;
      throw error;
    }));
  return {
    // As in a JPEG. Chromium follows the rotation of a PNG, and WebKit does not.
    ...upright(width, height, turnOf(chunks.get("eXIf") ?? new Uint8Array())),
    write: (out) => {
      const dots = (data: Uint8Array | "as packed", channels: number, depth: number, entries: Record<string, PDFObject>) => {
        const dictionary = {
          Type: "XObject",
          Subtype: "Image",
          Width: width,
          Height: height,
          BitsPerComponent: depth,
          DecodeParms: { Predictor: 15, Colors: channels, BitsPerComponent: depth, Columns: width },
          ...entries,
        };
        return out.register(
          data === "as packed" ? out.stream(join(packed), { ...dictionary, Filter: "FlateDecode" }) : out.flateStream(data, dictionary),
        );
      };
      const own = kind >= 4 ? channels - 1 : channels;
      const base = colorSpace(out, kind === 3 ? 3 : own, profile);
      const space = kind === 3 ? out.obj(["Indexed", base, palette.length / 3 - 1, PDFHexString.fromBytes(palette)]) : base;
      const mask = cover && { SMask: dots(cover.rows, 1, cover.depth, { ColorSpace: name("DeviceGray") }) };
      return dots(colors === rows && !interlaced ? "as packed" : colors, own, depth, { ColorSpace: space, ...mask });
    },
  };
};

const readJpeg = async (bytes: Uint8Array, pace: Pace): Promise<Picture> => {
  const view = viewOf(bytes);
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  const profile: Uint8Array[] = [];
  let frame: { width: number; height: number; ids: number[] } | undefined;
  let [turn, adobe, jfif, scans] = [0, false, false, 0];
  for (let at = 2; ; ) {
    const start = at;
    if (at < bytes.length && bytes[at] !== 0xff) throw broken("A part of the picture is damaged.");
    while (bytes[at] === 0xff) at++;
    const marker = bytes[at++];
    if (marker === undefined) throw cutOff();
    if (marker === 0xd9) break;
    if (at + 2 > bytes.length) throw cutOff();
    const length = view.getUint16(at);
    if (length < 2) throw broken("A part of the picture is damaged.");
    if (at + length > bytes.length) throw cutOff();
    const data = bytes.subarray(at + 2, at + length);
    at += length;
    const label = latin1(data.subarray(0, 12));
    // Tables and restarts have markers in this range as well.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const colors = data[5] ?? 0;
      if (marker > 0xc2 || data[0] !== 8 || !DEVICE[colors]) throw broken("A PDF cannot show this kind of JPEG.");
      if (frame || data.length < 6 + colors * 3) throw broken("A part of the picture is damaged.");
      const [height, width] = [viewOf(data).getUint16(1), viewOf(data).getUint16(3)];
      if (!width || !height) throw broken("The picture has no size.");
      frame = { width, height, ids: Array.from({ length: colors }, (_, i) => data[6 + i * 3]!) };
    } else if (marker === 0xe1) {
      if (turn === 0 && label.startsWith("Exif\0\0")) turn = turnOf(data.subarray(6));
    } else if (marker === 0xe2 && label === "ICC_PROFILE\0" && data.length > 14) profile[data[12]!] = data.subarray(14);
    if (marker === 0xee && label.startsWith("Adobe")) adobe = true;
    if (marker === 0xe0 && label.startsWith("JFIF")) jfif = true;
    if (marker === 0xda) {
      if (!frame) throw broken("The picture has no size.");
      scans++;
      // The dots end at the next marker. Behind 0xff, a zero and the numbers of restarts belong to them.
      for (at = bytes.indexOf(0xff, at); at >= 0; at = bytes.indexOf(0xff, at)) {
        const next = bytes[at + 1];
        if (next === undefined) throw cutOff();
        if (next !== 0 && next !== 0xff && (next < 0xd0 || next > 0xd7)) break;
        at += next === 0xff ? 1 : 2;
        if (pace.due) await pace.pause();
      }
      if (at < 0) throw cutOff();
    }
    // Everything that a program or a camera adds stays out, for example the place of a photo. Readers disagree about a
    // rotation that is written here, so only the page says how the picture lies.
    const added = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
    if (!added) kept.push(bytes.subarray(start, at));
  }
  if (!frame || scans === 0) throw broken("The picture has no dots.");
  const { width, height, ids } = frame;
  const data = join([...kept, Uint8Array.of(0xff, 0xd9)]);
  return {
    ...upright(width, height, turn),
    write: (out) =>
      out.register(
        out.stream(data, {
          Type: "XObject",
          Subtype: "Image",
          Width: width,
          Height: height,
          BitsPerComponent: 8,
          ColorSpace: colorSpace(out, ids.length, profile.length > 0 ? join(profile.filter(Boolean)) : undefined),
          Filter: "DCTDecode",
          // Without a mark of Adobe or JFIF, only the names of the channels tell that they are red, green and blue.
          ...(!adobe && !jfif && latin1(Uint8Array.from(ids)) === "RGB" ? { DecodeParms: { ColorTransform: 0 } } : {}),
          // Programs of Adobe store the four printing colors the other way round.
          ...(adobe && ids.length === 4 ? { Decode: [1, 0, 1, 0, 1, 0, 1, 0] } : {}),
        }),
      ),
  };
};

/** `scratch` is any document of the library. Nothing is written into it. */
export const readPicture = async (bytes: Uint8Array, scratch: PDFContext, pace: Pace): Promise<Picture> => {
  if (SIGNATURE.every((byte, index) => bytes[index] === byte)) return readPng(bytes, scratch, pace);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return readJpeg(bytes, pace);
  throw broken("The picture is no PNG and no JPEG.");
};
