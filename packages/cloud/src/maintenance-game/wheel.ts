/** The wheel has this many lugs. One of them is orange, so the eye can follow a whole turn. */
export const LUGS = 9;
/**
 * Where the wheel stands in the next picture, counted in lugs, at speed `v` and `dt` seconds later. A true turn would
 * take a lug past the place of the next one between two pictures, and the wheel would seem to stand or to run backwards.
 * So it turns slower than the road, faster when the robot is faster, and never more than two fifths of a lug at once,
 * however few pictures there are.
 */
export const rolled = (wheel: number, v: number, dt: number) => (wheel + Math.min(0.4, (dt * 1.6 * v) / (1 + v / 26))) % LUGS;
/** The angle of a lug on the visible half of the wheel: 0 is on the road, half a turn is the top. Lugs move upwards. */
export const lugAngle = (i: number, wheel: number) => (((i + wheel) / LUGS) % 1) * Math.PI * 2;
