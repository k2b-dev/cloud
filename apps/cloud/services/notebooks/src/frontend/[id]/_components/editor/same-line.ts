/** A table lines its columns up anew when a longer cell comes, so the width of a gap says nothing about a line. */
export const plainLines = (text: string) => text.split("\n").map((line) => line.replace(/[ \t]+/g, " "));

/**
 * Where a line of `before` stands in `after`, both counted from 1. Only the two texts are known, and not what people did
 * in between, so nothing is guessed: lines that say the same are told apart by the lines above and below them, and the
 * answer is `null` unless exactly one place fits.
 */
export const sameLine = (before: string, after: string, line: number): number | null => {
  if (before === after) return line;
  const [old, now] = [plainLines(before), plainLines(after)];
  const at = line - 1;
  const text = old[at];
  if (!text?.trim()) return null;
  const places = (lines: string[]) => lines.flatMap((other, index) => (other === text ? [index] : []));
  const [were, are] = [places(old), places(now)];
  if (were.length === 1) return are.length === 1 ? are[0]! + 1 : null;
  /** The places that still fit once enough lines on this side are compared to know the line from its equals. */
  const fitting = (side: 1 | -1) => {
    let [equals, fit] = [were.filter((index) => index !== at), are];
    for (let step = side; equals.length > 0; step += side) {
      // Past the first or the last line there is nothing, and that tells lines apart as well.
      const next = old[at + step];
      equals = equals.filter((index) => old[index + step] === next);
      fit = fit.filter((index) => now[index + step] === next);
    }
    return fit;
  };
  const [above, below] = [fitting(-1), fitting(1)];
  if (above.length === 1 && below.length === 1) return above[0] === below[0] ? above[0]! + 1 : null;
  // One side has changed. The other one decides only while none of the equal lines came or went.
  const [only, ...more] = [...above, ...below];
  return only !== undefined && more.length === 0 && were.length === are.length ? only + 1 : null;
};
