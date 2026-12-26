export const TAU = Math.PI * 2;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
export const ease = (k: number) => k * k * (3 - 2 * k);
/** 0…1 with a small overshoot, for things that pop up. */
export const spring = (k: number) => (k >= 1 ? 1 : 1 + 2.4 * (k - 1) ** 3 + 1.4 * (k - 1) ** 2);
/** How far a value moves towards its goal in `dt`, whatever the frame rate. */
export const toward = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
/** A fixed „random“ number 0…1 for a whole number; `n` picks an independent row. */
export const hash = (i: number, n: number) => {
  let h = Math.imul(i ^ Math.imul(n, 374761393), 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
export const noise = (x: number, n: number) => {
  const i = Math.floor(x);
  return lerp(hash(i, n), hash(i + 1, n), ease(x - i));
};
/** An entry that is always there; a hole in a list is a mistake in the game, not a case to handle. */
export const nth = <T>(list: readonly T[], i: number): T => {
  const q = list[i];
  if (q === undefined) throw new RangeError(`no entry ${i}`);
  return q;
};
