export type Point = readonly [x: number, y: number];

/**
 * A smooth path through the points from index `from` to `to` that never swings above or below them. The direction at
 * each point comes from all points, so two parts of one series join without a corner.
 */
export const curve = (points: readonly Point[], from = 0, to = points.length - 1): string => {
  if (to - from < 1) return "";
  const slope = points.slice(1).map(([x, y], index) => (y - points[index]![1]) / (x - points[index]![0]));
  // flat where the series turns, else the harmonic mean of both sides: neither lets the curve overshoot
  const direction = points.map((_, index) => {
    const before = slope[index - 1];
    const after = slope[index];
    if (before === undefined || after === undefined) return before ?? after ?? 0;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  const pair = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  let path = `M${pair(...points[from]!)}`;
  for (let index = from; index < to; index++) {
    const [x, y] = points[index]!;
    const [nextX, nextY] = points[index + 1]!;
    const third = (nextX - x) / 3;
    path += `C${pair(x + third, y + direction[index]! * third)} ${pair(nextX - third, nextY - direction[index + 1]! * third)} ${pair(nextX, nextY)}`;
  }
  return path;
};
