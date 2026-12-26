import { clamp, ease, hash, lerp, nth } from "./math";

/** Red, green and blue, 0…255. */
export type Colour = readonly [number, number, number];
export const NAMES = [
  "top",
  "high",
  "low",
  "sun",
  "glow",
  "far",
  "snow",
  "mid",
  "shore",
  "lake",
  "deep",
  "hill",
  "ground",
  "earth",
  "cloud",
] as const;
export type SceneName = "morning" | "day" | "mist" | "golden" | "dusk" | "night" | "dawn";
type Scene = { stars: number; night: number; sun: number; stay: readonly [number, number]; next: SceneName[]; colours: Colour[] };
export type Colours = Record<(typeof NAMES)[number], Colour> & { stars: number; night: number };
export type Sky = {
  k: number;
  first: SceneName;
  now: SceneName;
  then: SceneName;
  sunAt: number;
  moonAt: number;
  thin: number;
  aurora: boolean;
  enter: (name: SceneName) => void;
  step: (dt: number) => void;
  share: (name: SceneName) => number;
};
/**
 * How the sky can look: stars, darkness, how high the sun stands, how long it stays like this (seconds), what may come
 * next, and the colours of NAMES.
 */
const hex = (h: string): Colour => [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4), 16)];
const scene = (stars: number, night: number, sun: number, stay: readonly [number, number], next: SceneName[], colours: string): Scene => ({
  stars,
  night,
  sun,
  stay,
  next,
  colours: colours.split(" ").map(hex),
});
export const SCENES: Record<SceneName, Scene> = {
  morning: scene(
    0,
    0,
    0.55,
    [5, 14],
    ["day", "day", "mist"],
    "e6eefe e2ebfd ffeeda fffdf6 fff0cf aec5ee ffffff 8fb0e2 7098cd deeafb a3c6ec 8fc0d3 5a9db0 2b6a86 ffffff",
  ),
  day: scene(
    0,
    0,
    0.72,
    [8, 24],
    ["golden", "golden", "mist"],
    "dbe8ff cfe1ff eef6ff ffffff fff6d8 a3bff0 ffffff 7fa6e4 5d8dce cfe2fc 8ab5ec 7bbccb 4496a4 1f6079 ffffff",
  ),
  mist: scene(
    0,
    0.05,
    0.42,
    [8, 18],
    ["day", "golden"],
    "ccd8e6 d9e2ea eef0ec fffdf2 fff3d2 c6d2df f7fafc b2c1d2 9db0c4 e2e9ee bccbd8 a3c3c6 6f9fa3 356672 ffffff",
  ),
  golden: scene(
    0,
    0.15,
    0.24,
    [4, 13],
    ["dusk"],
    "b9c8f2 f3cdc6 ffd29b fff8e6 ffc67a b49fd0 ffe9d6 9484c2 7672b5 fbd3ae a090c8 7385b6 4b6a9b 283f70 ffe3cf",
  ),
  dusk: scene(
    0.1,
    0.5,
    -0.12,
    [2, 8],
    ["night"],
    "5a63a8 b87aa8 ff9f7a ffe6c4 ff7f50 8d78b4 f3bfc0 6a62a3 525495 e59c98 6a64a6 454f8c 303f77 1c2856 e2a3b4",
  ),
  night: scene(
    1,
    1,
    0,
    [16, 42],
    ["dawn"],
    "101a3d 22315f 41548a f2f5ff 9db4ff 34457c 6d80b5 283767 202d59 3a4c80 1c2850 1b274f 131d3f 0b122b 3b4a7a",
  ),
  dawn: scene(
    0,
    0.3,
    0.08,
    [3, 9],
    ["morning", "morning", "mist"],
    "a9b9ea d9c3dd ffcfb0 fff3e0 ffb98a a9add8 fff0ea 8590c6 6678b4 f3cfc4 8495cc 6585b8 456a9f 25457c ffe6e0",
  ),
};
export const mix = (a: Colour, b: Colour, k: number): Colour => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
export const css = (c: Colour, a = 1) => `rgb(${c[0] | 0} ${c[1] | 0} ${c[2] | 0} / ${a})`;
export const tone = (a: Colour, b: Colour, k: number, alpha = 1) => css(mix(a, b, k), alpha);
/**
 * The sky of one round. It begins anywhere in the day and nobody can tell when the night comes. `not` is the scene the
 * last round began with. `now` turns into `then` while `k` runs from 0 to 1.
 */
export function heavens(seed: number, not?: SceneName): Sky {
  let n = 0,
    t = 0,
    stay = 0,
    turn = 1;
  const roll = (a: number, b: number) => lerp(a, b, hash(seed, 401 + n++)),
    any = <T>(list: readonly T[]) => nth(list, Math.min(list.length - 1, Math.floor(roll(0, list.length))));
  const first = any((["morning", "day", "mist", "golden", "dusk", "night", "dawn"] as const).filter((q) => q !== not)),
    sunAt = any([0.26, 0.74]),
    moonAt = any([0.3, 0.7]);
  const s: Sky = {
    k: 0,
    first,
    now: first,
    then: first,
    sunAt,
    moonAt,
    thin: 0,
    aurora: false,
    enter(name) {
      s.now = name;
      s.then = any(SCENES[name].next);
      s.k = t = 0;
      stay = roll(...SCENES[name].stay);
      turn = roll(7, 13);
      if (name === "dusk") dream();
    },
    step(dt) {
      t += dt;
      s.k = clamp((t - stay) / turn, 0, 1);
      if (s.k === 1) s.enter(s.then);
    },
    /** How much of a scene there is now, 0…1. */
    share: (name) => (s.now === name ? 1 - ease(s.k) : 0) + (s.then === name ? ease(s.k) : 0),
  };
  /** Every night has its own moon, and some have northern lights. */
  const dream = () => {
    s.thin = any([0, 0, 0.55]);
    s.aurora = roll(0, 1) < 0.4;
  };
  dream();
  s.enter(first);
  stay *= roll(0.5, 1);
  return s;
}
/** The colours of the sky. On a dark page the whole day is a twilight: every scene leans towards the night. */
export function colours(dark: boolean, sky: Sky): Colours {
  const a = SCENES[sky.now],
    b = SCENES[sky.then],
    k = ease(sky.k),
    night = SCENES.night.colours;
  const colour = (n: (typeof NAMES)[number]): Colour => {
    const j = NAMES.indexOf(n),
      c = mix(nth(a.colours, j), nth(b.colours, j), k);
    return dark ? mix(c, nth(night, j), n === "sun" ? 0 : n === "glow" ? 0.3 : 0.77) : c;
  };
  const dim = lerp(a.night, b.night, k),
    stars = lerp(a.stars, b.stars, k);
  return {
    top: colour("top"),
    high: colour("high"),
    low: colour("low"),
    sun: colour("sun"),
    glow: colour("glow"),
    far: colour("far"),
    snow: colour("snow"),
    mid: colour("mid"),
    shore: colour("shore"),
    lake: colour("lake"),
    deep: colour("deep"),
    hill: colour("hill"),
    ground: colour("ground"),
    earth: colour("earth"),
    cloud: colour("cloud"),
    night: dark ? lerp(dim, 1, 0.8) : dim,
    stars: dark ? lerp(stars, 1, 0.25) : stars,
  };
}
export const ORANGE: Colour = [234, 88, 12],
  WHITE: Colour = [255, 255, 255];
