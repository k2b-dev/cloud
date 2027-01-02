/** Code points from the first to the last one, both included. */
export type CodeRange = readonly [first: number, last: number];

/** Units per em and line metrics of the Tabler font, so an empty place is as large as an icon. */
const EM = 1000;
const ASCENT = 900;
const DESCENT = -100;

const table = (...fields: (readonly [bytes: 1 | 2 | 4, ...values: number[]])[]): Buffer =>
  Buffer.concat(
    fields.flatMap(([bytes, ...values]) =>
      values.map((value) => {
        const field = Buffer.alloc(bytes);
        field.writeUIntBE(value < 0 ? value + 2 ** (8 * bytes) : value, 0, bytes);
        return field;
      }),
    ),
  );

const checksum = (bytes: Buffer): number => {
  let sum = 0;
  for (let at = 0; at < bytes.length; at += 4) sum = (sum + Buffer.concat([bytes.subarray(at, at + 4)], 4).readUInt32BE()) % 2 ** 32;
  return sum;
};

/** The code points in order, with neighbours joined to ranges. */
export const codeRanges = (points: Iterable<number>): CodeRange[] => {
  const ranges: [number, number][] = [];
  for (const point of [...new Set(points)].sort((a, b) => a - b)) {
    const previous = ranges.at(-1);
    if (previous && point === previous[1] + 1) previous[1] = point;
    else ranges.push([point, point]);
  }
  return ranges;
};

/**
 * A TrueType font that draws nothing for the characters of `groups`, one em wide each, and has no other character. Take
 * the groups from `codeRanges`. Every range uses the glyphs from 1 on again, because a character map counts glyphs up
 * within a range.
 */
export function emptyFont(groups: readonly CodeRange[]): Buffer {
  if (!groups.length) throw new Error("An empty font needs a character");
  const glyphs = 1 + Math.max(...groups.map(([first, last]) => last - first + 1));

  // Characters of the basic plane once more in the older format, which some systems look for first.
  const basic: CodeRange[] = [
    ...groups.filter(([first]) => first < 0xffff).map(([first, last]) => [first, Math.min(last, 0xfffe)] as const),
  ];
  const segments = basic.length + 1;
  const power = 2 ** Math.floor(Math.log2(segments));
  const format4 = table(
    [2, 4, 16 + 8 * segments, 0, 2 * segments, 2 * power, Math.log2(power), 2 * (segments - power)],
    [2, ...basic.map(([, last]) => last), 0xffff, 0],
    [2, ...basic.map(([first]) => first), 0xffff],
    [2, ...basic.map(([first]) => (0x10001 - first) % 0x10000), 1],
    [2, ...Array<number>(segments).fill(0)],
  );
  const format12 = table(
    [2, 12, 0],
    [4, 16 + 12 * groups.length, 0, groups.length],
    [4, ...groups.flatMap(([first, last]) => [first, last, 1])],
  );

  const names = [
    [1, "Empty"],
    [2, "Regular"],
    [4, "Empty"],
    [6, "Empty"],
  ] as const;
  const text = names.map(([, value]) => Buffer.from(value, "utf16le").swap16());
  let offset = 0;
  const records = names.flatMap(([id], index) => {
    const record = [3, 1, 0x409, id, text[index]!.length, offset];
    offset += text[index]!.length;
    return record;
  });

  const tables: Record<string, Buffer> = {
    "OS/2": table(
      [2, 4, EM, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0],
      [1, ...Array<number>(10).fill(0)],
      [4, 0, 0, 0, 0, 0],
      [2, 0x40, Math.min(groups[0]![0], 0xffff), Math.min(groups.at(-1)![1], 0xffff)],
      [2, ASCENT, DESCENT, 0, ASCENT, -DESCENT],
      [4, 0, 0],
      [2, 0, 0, 0, 0, 0],
    ),
    cmap: Buffer.concat([table([2, 0, 2, 3, 1], [4, 20], [2, 3, 10], [4, 20 + format4.length]), format4, format12]),
    // Four bytes that no glyph uses: some systems refuse a font whose drawings have no length at all.
    glyf: Buffer.alloc(4),
    head: table([2, 1, 0, 1, 0], [4, 0, 0x5f0f3cf5], [2, 0, EM], [4, 0, 0, 0, 0], [2, 0, 0, 0, 0, 0, 8, 2, 0, 0]),
    hhea: table([2, 1, 0, ASCENT, DESCENT, 0, EM, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1]),
    hmtx: Buffer.concat([table([2, EM, 0]), Buffer.alloc(2 * (glyphs - 1))]),
    loca: Buffer.alloc(2 * (glyphs + 1)),
    maxp: table([2, 1, 0, glyphs, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]),
    name: Buffer.concat([table([2, 0, names.length, 6 + 12 * names.length, ...records]), ...text]),
    post: table([4, 0x30000, 0], [2, 0, 0], [4, 0, 0, 0, 0, 0]),
  };

  const tags = Object.keys(tables);
  const largest = 2 ** Math.floor(Math.log2(tags.length));
  const header = [table([4, 0x10000], [2, tags.length, 16 * largest, Math.log2(largest), 16 * (tags.length - largest)])];
  const body: Buffer[] = [];
  let at = 12 + 16 * tags.length;
  let headAt = 0;
  for (const tag of tags) {
    const bytes = tables[tag]!;
    if (tag === "head") headAt = at;
    header.push(Buffer.from(tag.padEnd(4)), table([4, checksum(bytes), at, bytes.length]));
    const padded = Buffer.concat([bytes], Math.ceil(bytes.length / 4) * 4);
    body.push(padded);
    at += padded.length;
  }
  const font = Buffer.concat([...header, ...body]);
  font.writeUInt32BE((0xb1b0afba - checksum(font) + 2 ** 32) % 2 ** 32, headAt + 8);
  return font;
}
