/**
 * Unpacks raw DEFLATE (RFC 1951) data at once, which no browser interface can do: `DecompressionStream` answers later,
 * and until then the browser would go on with a page that has no styles yet.
 *
 * It travels as text in the head of a page (`first-styles.ts`), so it uses nothing from outside itself. It trusts its
 * input: the server packs it into the same page.
 */
export function inflate(data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  let bits = 0;
  let held = 0;
  let to = 0;
  const read = (count: number): number => {
    while (held < count) {
      bits |= data[at++]! << held;
      held += 8;
    }
    const value = bits & ((1 << count) - 1);
    bits >>>= count;
    held -= count;
    return value;
  };
  // A code table: how many codes have each length, and the symbols in the order of their codes.
  const table = (lengths: number[]) => {
    const counts = new Uint16Array(16);
    for (const length of lengths) counts[length]!++;
    counts[0] = 0;
    const starts = new Uint16Array(16);
    for (let length = 1; length < 16; length++) starts[length] = starts[length - 1]! + counts[length - 1]!;
    const symbols = new Uint16Array(lengths.length);
    for (let symbol = 0; symbol < lengths.length; symbol++) if (lengths[symbol]) symbols[starts[lengths[symbol]!]!++] = symbol;
    return { counts, symbols };
  };
  const symbol = ({ counts, symbols }: { counts: Uint16Array; symbols: Uint16Array }): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; ; length++) {
      code |= read(1);
      const count = counts[length]!;
      if (code - first < count) return symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
  };
  // The lengths and distances of a repeated piece: each step of extra bits doubles the width of what follows.
  const ranges = (count: number, start: number, perStep: number) => {
    const bases: number[] = [];
    const extras: number[] = [];
    for (let index = 0, base = start; index < count; index++) {
      const extra = Math.max(0, Math.floor(index / perStep) - 1);
      bases.push(base);
      extras.push(extra);
      base += 1 << extra;
    }
    return { bases, extras };
  };
  const lengths = ranges(28, 3, 4);
  lengths.bases.push(258);
  lengths.extras.push(0);
  const distances = ranges(30, 1, 2);
  for (let last = 0; !last; ) {
    last = read(1);
    const kind = read(2);
    if (kind === 0) {
      bits = held = 0;
      const length = data[at]! | (data[at + 1]! << 8);
      at += 4;
      out.set(data.subarray(at, at + length), to);
      at += length;
      to += length;
      continue;
    }
    let codes: number[];
    let split = 288;
    if (kind === 1) {
      codes = Array.from({ length: 320 }, (_, index) => (index < 144 ? 8 : index < 256 ? 9 : index < 280 ? 7 : index < 288 ? 8 : 5));
    } else {
      split = read(5) + 257;
      const total = split + read(5) + 1;
      const given = read(4) + 4;
      const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const first = Array.from({ length: 19 }, () => 0);
      for (let index = 0; index < given; index++) first[order[index]!] = read(3);
      const codeLengths = table(first);
      codes = [];
      while (codes.length < total) {
        const value = symbol(codeLengths);
        if (value < 16) codes.push(value);
        else {
          const repeated = value === 16 ? codes[codes.length - 1]! : 0;
          for (let left = value === 16 ? read(2) + 3 : value === 17 ? read(3) + 3 : read(7) + 11; left > 0; left--) codes.push(repeated);
        }
      }
    }
    const literals = table(codes.slice(0, split));
    const offsets = table(codes.slice(split));
    for (;;) {
      const value = symbol(literals);
      if (value === 256) break;
      if (value < 256) {
        out[to++] = value;
        continue;
      }
      let length = lengths.bases[value - 257]! + read(lengths.extras[value - 257]!);
      const step = symbol(offsets);
      for (const distance = distances.bases[step]! + read(distances.extras[step]!); length > 0; length--, to++)
        out[to] = out[to - distance]!;
    }
  }
  return out;
}
