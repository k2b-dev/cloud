import { deflateSync } from "node:zlib";
import { jpeg } from "./pictures";
import { concat, latin1, RawPdf } from "./raw-pdf";

/** Pages with any content, and content that is made at random, always the same for the same number. */

export type Content = string | Uint8Array | readonly (string | Uint8Array)[] | undefined;
/** A file with one page that has this content and these entries. */
export const onePage = (
  contents: Content,
  { entries = "/MediaBox [0 0 300 200]", resources = true, deflate = false, filters = "", filler = new Uint8Array() } = {},
) => {
  const draft = new RawPdf();
  const [catalog, tree] = [draft.reserve(), draft.reserve()];
  const font = draft.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const hidden = draft.add("<< /Type /OCG /Name (hidden) >>");
  const single = typeof contents === "string" || contents instanceof Uint8Array;
  const streams = (single ? [contents] : (contents ?? [])).map(
    (content) => `${draft.stream(filters && `/Filter [${filters}]`, content, deflate)} 0 R`,
  );
  const value = contents === undefined ? "" : `/Contents ${single ? streams[0] : `[${streams.join(" ")}]`}`;
  const own = resources
    ? `/Resources << /Font << /F1 ${font} 0 R >> /Properties << /Off ${hidden} 0 R >> /ColorSpace << /Own [/Indexed /DeviceRGB 1 <FF000000FF00>] >> >>`
    : "";
  if (filler.length > 0) draft.stream("", filler);
  const page = draft.add(`<< /Type /Page /Parent ${tree} 0 R ${entries} ${value} ${own} >>`);
  draft.set(tree, `<< /Type /Pages /Count 1 /Kids [${page} 0 R] >>`);
  draft.set(catalog, `<< /Type /Catalog /Pages ${tree} 0 R /OCProperties << /OCGs [${hidden} 0 R] /D << /OFF [${hidden} 0 R] >> >> >>`);
  return draft.build(catalog);
};

/** Packing takes far longer than everything that a test does with the file. */
const spaces = new Map<number, Uint8Array>();
/** Spaces as content that is packed twice. Each further step takes them for data and gives almost as many spaces again. */
export const packedSpaces = (size: number, steps: number) => {
  const packed = spaces.get(size) ?? new Uint8Array(deflateSync(deflateSync(Buffer.alloc(size, " "), { level: 9 }), { level: 9 }));
  spaces.set(size, packed);
  return onePage(packed, {
    filters: `/FlateDecode /FlateDecode ${"/RunLengthDecode ".repeat(steps)}`,
    // Nothing packs this part, so the file is large enough for the largest limit of one page.
    filler: Uint8Array.from({ length: 5 * 1024 * 1024 }, (_, at) => Math.imul(at, 2654435761) >>> 24),
  });
};

const ascii85 = (data: Uint8Array) => {
  let text = "";
  for (let at = 0; at < data.length; at += 4) {
    const part = data.subarray(at, at + 4);
    let value = [0, 1, 2, 3].reduce((sum, i) => sum * 256 + (part[i] ?? 0), 0);
    let letters = "";
    for (let i = 0; i < 5; i++) {
      letters = String.fromCharCode(33 + (value % 85)) + letters;
      value = Math.floor(value / 85);
    }
    text += letters.slice(0, part.length + 1);
  }
  return latin1(`${text}~>`);
};
/** Only letters and marks that start anew, so every code has 9 bits. */
const lzw = (data: Uint8Array) => {
  const codes = [...data].flatMap((byte, index) => (index % 200 === 0 ? [256, byte] : [byte]));
  const bits = [...codes, 257].map((code) => code.toString(2).padStart(9, "0")).join("");
  return Uint8Array.from({ length: Math.ceil(bits.length / 8) }, (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8).padEnd(8, "0"), 2));
};
const runs = (data: Uint8Array) =>
  concat([
    ...Array.from({ length: Math.ceil(data.length / 128) }, (_, i) => {
      const part = data.subarray(i * 128, i * 128 + 128);
      return concat([Uint8Array.of(part.length - 1), part]);
    }),
    Uint8Array.of(128),
  ]);
const FILTERS = {
  A85: ascii85,
  AHx: (data: Uint8Array) => latin1(`${Buffer.from(data).toString("hex")}>`),
  Fl: (data: Uint8Array) => new Uint8Array(deflateSync(data)),
  LZW: lzw,
  RL: runs,
  // Not real fax data. No reader looks into it to find its end.
  CCF: (data: Uint8Array) => data,
  DCT: () => jpeg({ width: 8, height: 8, colors: "gray" }),
};
type Filter = keyof typeof FILTERS;
const CHAINS: readonly (readonly Filter[])[] = [
  [],
  [],
  ["A85"],
  ["AHx"],
  ["Fl"],
  ["LZW"],
  ["RL"],
  ["A85", "Fl"],
  ["AHx", "RL"],
  ["CCF"],
  ["DCT"],
  ["A85", "DCT"],
];
const LONG = {
  A85: "ASCII85Decode",
  AHx: "ASCIIHexDecode",
  Fl: "FlateDecode",
  LZW: "LZWDecode",
  RL: "RunLengthDecode",
  CCF: "CCITTFaxDecode",
  DCT: "DCTDecode",
};

/** Content of a page that is made at random: whole, cut into several streams, or with one byte that is gone or changed. */
export const randomContent = (seed: number): Uint8Array[] => {
  let state = (seed * 2654435761) >>> 0;
  const next = (below: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) % below;
  };
  const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
  const chance = (percent: number) => next(100) < percent;
  const number = () => pick(["0", "1", "-3", ".5", "12.25", "+4", "60.", `${next(200)}`]);
  /** Bytes that look like the end of something. */
  const letters = (count: number) =>
    Array.from({ length: count }, () => pick([..."EEII  \n>~~QQq()[]<%/\\0\0\x80\xff", String.fromCharCode(next(256))])).join("");
  const texts = ["(Q EI q)", "(\\) Q (EI) \\()", "(a\nQ\nEI Q)", "<51 45 49>", "<5145492>", "()", "(\xc4 EI \xd6 ~>)"];

  const picture = (): string => {
    const chain = pick(CHAINS);
    const [width, height] = [1 + next(9), 1 + next(9)];
    const space = pick([
      { name: "/G", channels: 1, bits: [1, 2, 4, 8] },
      { name: "/DeviceRGB", channels: 3, bits: [8] },
      { name: "/Own", channels: 1, bits: [1] },
      { name: "[/I /RGB 1 <FF000000FF00>]", channels: 1, bits: [1] },
    ]);
    const bits = pick(space.bits);
    const size = Math.ceil((width * space.channels * bits) / 8) * height;
    // Now and then the data is longer than the dots need, or too short.
    let data: Uint8Array = latin1(letters(Math.max(0, size + (chance(12) ? next(9) - 3 : 0))));
    for (const filter of chain.toReversed()) data = FILTERS[filter](data);
    let written = Buffer.from(data).toString("latin1");
    if (chain[0] === "A85" || chain[0] === "AHx") written = written.replace(/.{30}/gs, pick(["$&", "$&\n"]));
    const long = chance(50);
    const names = chain.map((filter) => `/${long ? LONG[filter] : filter}`);
    const filter =
      names.length === 0 ? "" : `/${long ? "Filter" : "F"} ${names.length === 1 && chance(50) ? names[0] : `[${names.join(" ")}]`}`;
    const entries = [`/${long ? "Width" : "W"} ${width}`, `/H ${height}`, `/BPC ${bits}`, `/CS ${space.name}`, filter].filter(Boolean);
    return `BI ${entries.join(pick([" ", "\n"]))}${pick([" ", "\n"])}ID${pick([" ", "\n"])}${written}${pick(["\n", " ", "\n", ""])}EI`;
  };
  const block = (depth: number): string[] => {
    const inner = () => (depth > 3 ? [] : Array.from({ length: next(4) }, () => block(depth + 1)).flat());
    // Now and then nothing ends it.
    const end = (word: string) => (chance(8) ? [] : [word]);
    switch (next(13)) {
      case 0:
      case 1:
      case 2:
        return ["q", ...inner(), ...end("Q")];
      case 3:
        return ["BT", "/F1 12 Tf", `${number()} ${number()} Td`, `${pick(texts)} Tj`, ...inner(), ...end("ET")];
      case 4:
        return [`[${pick(texts)} -20 ${pick(texts)}] TJ`];
      case 5:
        return [
          pick(["/P <</MCID 0>> BDC", "/OC /Off BDC", "/Q BMC", "/S <</ActualText (EMC Q) /L [/Q (q)]>> BDC"]),
          ...inner(),
          ...end("EMC"),
        ];
      case 6:
        return [`${number()} 0 0 ${number()} ${number()} ${number()} cm`];
      case 7:
        return [pick(["1 0 0 rg", "0 0 1 RG", "0.5 g", "/Own cs", "1 sc", "[3 1] 0 d", "/Q MP", "/EI <</Q (EI)>> DP"])];
      case 8:
      case 9:
        return [picture()];
      default:
        return [`${number()} ${number()} ${number()} ${number()} re`, pick(["f", "S", "n", "W n", "f*", "B"])];
    }
  };
  const list = Array.from({ length: 1 + next(8) }, () => block(0)).flat();
  // A word that is too much, or that no program knows.
  if (chance(12))
    list.splice(next(list.length + 1), 0, pick(["Q", "Q", "EMC", "ET", "q1", "Qq", "EI", "xyz", ")", "]", ">>", "rg", "\xc4", "1 2"]));
  const gaps = pick([[" "], ["\n"], [" ", "\n", "\r\n", "\t", "\0", " % Q EI ( [ <\n", "%\n"], [" ", " ", " ", "\n", "\n", ""]]);
  let content = latin1(list.map((part) => part + pick(gaps)).join(""));
  if (content.length > 0 && chance(30)) {
    const at = next(content.length);
    content = chance(50)
      ? concat([content.subarray(0, at), content.subarray(at + 1)])
      : content.with(at, chance(50) ? next(256) : pick([..."EIQq()<>[]~ \n"]).charCodeAt(0));
  }
  const cuts = chance(30) ? Array.from({ length: 1 + next(3) }, () => next(content.length + 1)).sort((a, b) => a - b) : [];
  return [0, ...cuts].map((from, index) => content.slice(from, cuts[index] ?? content.length));
};
