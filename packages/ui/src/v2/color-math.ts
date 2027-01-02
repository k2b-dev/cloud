/**
 * The numbers behind the wheel of a `ColorInput`: a colour as hue, saturation and brightness, its way to `#rrggbb` and
 * back, its place on the wheel, and the direction of a gradient. Pure, so a test can send thousands of colours through it.
 */
import { hexOf, rgbOf } from "./colors";

/** Hue in degrees (0 to below 360), saturation and brightness in percent; none of them rounded. */
export type Hsv = { hue: number; saturation: number; brightness: number };
/** Three numbers of a colour: red, green, blue (0 to 255), or hue, saturation, lightness (degrees and percent). */
export type Channels = readonly [number, number, number];

/** A turn within one circle: 0 to below 360. */
export const around = (degrees: number) => ((degrees % 360) + 360) % 360;
export const within = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The colour as `#rrggbb`. */
export const hsvCode = ({ hue, saturation, brightness }: Hsv): string => {
  const [s, v] = [saturation / 100, brightness / 100];
  const channel = (n: number) => {
    const k = (n + hue / 60) % 6;
    return 255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return hexOf([channel(5), channel(3), channel(1)]);
};

/** A grey has no hue and black no saturation: they keep the ones of `last`, so the handles stay where they were. */
export const codeHsv = (code: string, last: Hsv): Hsv => {
  const [r, g, b] = rgbOf(code) ?? [0, 0, 0];
  const most = Math.max(r, g, b);
  const range = most - Math.min(r, g, b);
  const sector = most === r ? (g - b) / range : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return {
    hue: range ? around(sector * 60) : last.hue,
    saturation: most ? (range / most) * 100 : last.saturation,
    brightness: (most / 255) * 100,
  };
};

export const hsvHsl = ({ hue, saturation, brightness }: Hsv): Channels => {
  const s = saturation / 100;
  const lightness = brightness * (1 - s / 2);
  // black and white have a saturation too: the one the colours beside them have
  const share = lightness > 50 ? 200 - brightness * (2 - s) : 100 * (2 - s);
  return [hue, share > 1e-9 ? within(((lightness > 50 ? brightness : 100) * s * 100) / share, 0, 100) : 0, lightness];
};

/** `last` gives the saturation where the lightness leaves none: at black. */
export const hslHsv = ([hue, saturation, lightness]: Channels): Hsv => {
  const s = saturation / 100;
  const brightness = lightness + s * Math.min(lightness, 100 - lightness);
  return { hue: around(hue), saturation: brightness ? 200 * (1 - lightness / brightness) : (200 * s) / (1 + s), brightness };
};

// The wheel: a ring for the hue, in it a triangle for saturation and brightness. All its lengths are shares of its radius,
// so the stylesheet alone sets its size.

/** The inner edge of the ring; v2.css draws the ring from there. */
export const RING = 0.86;
/** The middle of the ring, where its handle stands. */
export const RING_MIDDLE = (1 + RING) / 2;
/** From the middle to each corner of the triangle; v2.css insets its box by `(1 - TRIANGLE) / 2`. */
export const TRIANGLE = 0.82;
const HALF_SIDE = (TRIANGLE * Math.sqrt(3)) / 2;

export type Point = { x: number; y: number };

export const turned = ({ x, y }: Point, degrees: number): Point => {
  const angle = (degrees * Math.PI) / 180;
  return { x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) };
};

/**
 * Where a colour stands in the triangle. The pure hue is the corner at the handle of the ring, white the next one
 * clockwise, black the third: a colour is a mix of the three corners, and its shares are its place.
 */
export const placeOf = ({ hue, saturation, brightness }: Hsv): Point => {
  const pure = (saturation * brightness) / 10_000;
  const black = 1 - brightness / 100;
  const white = 1 - pure - black;
  return turned({ x: TRIANGLE * (1.5 * pure - 0.5), y: HALF_SIDE * (white - black) }, hue);
};

const corners: readonly Point[] = [
  { x: TRIANGLE, y: 0 },
  { x: -TRIANGLE / 2, y: HALF_SIDE },
  { x: -TRIANGLE / 2, y: -HALF_SIDE },
];

/** The nearest point of the triangle (not turned), so a drag past its edge goes on along the edge. */
const inTriangle = (point: Point): Point => {
  let nearest = point;
  let distance = Number.POSITIVE_INFINITY;
  let inside = true;
  corners.forEach((a, index) => {
    const b = corners[(index + 1) % corners.length] ?? a;
    const side = { x: b.x - a.x, y: b.y - a.y };
    const from = { x: point.x - a.x, y: point.y - a.y };
    if (side.x * from.y - side.y * from.x < 0) inside = false;
    const share = within((side.x * from.x + side.y * from.y) / (side.x ** 2 + side.y ** 2), 0, 1);
    const on = { x: a.x + share * side.x, y: a.y + share * side.y };
    const far = Math.hypot(point.x - on.x, point.y - on.y);
    if (far < distance) [nearest, distance] = [on, far];
  });
  return inside ? point : nearest;
};

/** How far beside the triangle a place is, 0 in it. */
export const besideTriangle = (point: Point, hue: number) => {
  const local = turned(point, -hue);
  const edge = inTriangle(local);
  return Math.hypot(local.x - edge.x, local.y - edge.y);
};

/** The colour at a place of the triangle: the way back from `placeOf`. Black keeps the saturation of `last`. */
export const colorAt = (point: Point, last: Hsv): Hsv => {
  const { x, y } = inTriangle(turned(point, -last.hue));
  const pure = within((x / TRIANGLE + 0.5) / 1.5, 0, 1);
  const black = within((1 - pure - y / HALF_SIDE) / 2, 0, 1);
  const brightness = (1 - black) * 100;
  // less than half a step of one channel: the very corner, where the saturation would be noise
  if (brightness < 50 / 255) return { ...last, brightness: 0 };
  return { hue: last.hue, saturation: within((pure / (1 - black)) * 100, 0, 100), brightness };
};

const EIGHTH = 45;
/** How near an eighth of the circle a turn comes to rest on it, in degrees. */
const REST = 6;

/** The whole degree of a turn by the pointer, or the eighth it rests on. */
export const restingAngle = (degrees: number) => {
  const eighth = Math.round(degrees / EIGHTH) * EIGHTH;
  return around(Math.abs(degrees - eighth) <= REST ? eighth : Math.round(degrees));
};

/**
 * Where a key takes a handle whose value goes from 0 to `max`, `big` with Shift; nothing for other keys. In a `circle`
 * (degrees) it goes on past the end.
 */
export const keyValue = (
  event: KeyboardEvent,
  value: number,
  { max, big = 10, circle }: { max: number; big?: number; circle?: boolean },
) => {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const by = event.shiftKey ? big : 1;
  const page = Math.round(max / 10);
  const next = new Map([
    ["ArrowRight", value + by],
    ["ArrowUp", value + by],
    ["ArrowLeft", value - by],
    ["ArrowDown", value - by],
    ["PageUp", value + page],
    ["PageDown", value - page],
    ["Home", 0],
    ["End", max],
  ]).get(event.key);
  return next === undefined ? undefined : circle ? around(next) : within(next, 0, max);
};
