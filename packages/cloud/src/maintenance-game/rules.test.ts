import { expect, test } from "bun:test";
import { hash } from "./math";
import { type GameEvent, HELP, type Move, type Obstacle, PAINT, type Round, rules, STEP } from "./rules";

/** One of the three moves. A duck ends when the key is let go, so whoever ducks early holds it. */
const act = (round: Round, move: Move, hold = false) => {
  if (move === "side") round.side(1);
  else if (move === "jump") round.jump();
  else {
    round.duck();
    if (!hold) round.up();
  }
};

/** An empty road at the speed of `far`, with one thing on it. The move is made `before` seconds ahead of its middle. */
const meet = (kind: Obstacle["kind"], before: number, move: Move, far = 300) => {
  const round = rules(5, false, 7);
  const { r } = round;
  r.d = far;
  r.v = round.pace(far);
  round.extend(far + 125 + r.v * 5);
  for (const list of [round.things, round.gaps, round.gifts]) list.length = 0;
  const at = far + r.v * 1.6;
  const half = r.v * 0.165;
  const thing: Obstacle = { d: at, lane: 1, x: 0, kind, tip: 0, seen: -9, done: false, gone: 0, way: 0 };
  if (kind === "g") round.gaps.push({ ...thing, a: at - half, b: at + half });
  else round.things.push(thing);
  const events: GameEvent[] = [];
  let done = false;
  while (r.d < at + r.v * 1.2 && !round.over) {
    if (!done && (at - r.d) / r.v <= before) {
      done = true;
      act(round, move, before > 0.5);
    }
    round.tick();
    events.push(...round.events.splice(0));
  }
  return { fell: round.over, close: events.some((e) => e.kind === "near") };
};
/** Everything ahead that is still in the way, in seconds from now. */
const ahead = ({ r, things, gaps }: Round) => [
  ...things.filter((o) => !o.gone && o.d > r.d).map((o) => (o.d - r.d) / r.v),
  ...gaps.filter((o) => !o.gone && o.b > r.d).map((o) => (o.a - r.d) / r.v),
];

const SPEEDS = [40, 150, 400, 800, 2000];
const steps = (from: number, to: number) => Array.from({ length: Math.round((to - from) / 0.01) + 1 }, (_, i) => from + i * 0.01);

test("whoever leaves it to the last moment is close every time: beside, over and under", () => {
  for (const far of SPEEDS) {
    for (const kind of ["h", "l", "b"] as const)
      for (const before of steps(0.14, 0.2))
        expect([before, meet(kind, before, "side", far)]).toEqual([before, { fell: false, close: true }]);
    for (const kind of ["l", "g"] as const)
      for (const before of steps(0.1, 0.2))
        expect([before, meet(kind, before, "jump", far)]).toEqual([before, { fell: false, close: true }]);
    for (const before of steps(0.05, 0.2)) expect([before, meet("b", before, "duck", far)]).toEqual([before, { fell: false, close: true }]);
  }
});

test("a move in good time is never close", () => {
  for (const far of SPEEDS) {
    for (const before of steps(0.36, 0.9))
      expect([before, meet("h", before, "side", far)]).toEqual([before, { fell: false, close: false }]);
    for (const before of steps(0.25, 0.9))
      expect([before, meet("b", before, "duck", far)]).toEqual([before, { fell: false, close: false }]);
    for (const kind of ["l", "g"] as const)
      for (const before of steps(0.25, 0.46))
        expect([before, meet(kind, before, "jump", far)]).toEqual([before, { fell: false, close: false }]);
  }
});

test("no move is a fall", () => {
  for (const kind of ["l", "g", "h", "b"] as const) expect(meet(kind, -1, "side").fell).toBe(true);
});

/** When an ordinary player moves, in seconds before the middle of the row: mostly in good time, now and then late. */
const USUAL: Record<Move, [from: number, to: number]> = { side: [0.3, 0.85], jump: [0.2, 0.46], duck: [0.15, 0.6] };
/** An ordinary player on a real course. Counts the things that asked for a move, and how many of them were close. */
const ride = (seed: number, far: number) => {
  const round = rules(seed, false, 7);
  const { r } = round;
  r.d = far;
  r.v = round.pace(far);
  round.extend(far + 125);
  const start = far + r.v * 1.5;
  const later = <T extends { d: number }>(list: T[]) => {
    while (list[0] && list[0].d < start) list.shift();
  };
  later(round.things);
  later(round.gaps);
  let row = 0;
  let lane = 1;
  let dice = 0;
  let made = false;
  let asked = 0;
  while (!round.over && r.t < 40) {
    round.gifts.length = 0;
    round.events.length = 0;
    const coming = [...round.things, ...round.gaps].filter((o) => o.d > r.d);
    const next = Math.min(...coming.map((o) => o.d));
    const kind = (l: number) => coming.find((o) => o.d === next && o.lane === l)?.kind;
    if (next !== row) {
      row = next;
      made = false;
      dice = hash(Math.round(next * 100), seed);
      const cost = (l: number) => (kind(l) === "h" ? 9 : kind(l) ? 0.5 : 0) + Math.abs(l - r.lane) * 0.15;
      lane = [0, 1, 2].reduce((a, b) => (cost(b) < cost(a) ? b : a));
      if (lane !== r.lane || kind(lane)) asked++;
    }
    const due = (move: Move) => (next - r.d) / r.v <= USUAL[move][0] + (USUAL[move][1] - USUAL[move][0]) * dice;
    const here = kind(lane);
    if (r.lane !== lane) {
      if (due("side") && r.moved > 0.12) round.side(Math.sign(lane - r.lane));
    } else if (here && here !== "h" && !made && due(HELP[here])) {
      made = true;
      act(round, HELP[here]);
    }
    round.tick();
  }
  return { asked, close: round.count.near };
};

test("in an ordinary round every sixth to tenth thing is close, slow and fast", () => {
  for (const far of [0, 1200]) {
    let asked = 0;
    let close = 0;
    for (let seed = 300; seed < 340; seed++) {
      const one = ride(seed, far);
      asked += one.asked;
      close += one.close;
    }
    expect(asked).toBeGreaterThan(400);
    expect(close / asked).toBeGreaterThan(1 / 10);
    expect(close / asked).toBeLessThan(1 / 6);
  }
});

test("the speed grows all the time, never with a jerk, and stays where one can still see and act", () => {
  const { pace } = rules(1, false, 7);
  let before = pace(0);
  let gain = 0;
  for (let d = 1; d < 9000; d++) {
    const v = pace(d);
    const now = (v - before) * v;
    expect(v).toBeGreaterThan(before);
    if (d > 1) expect(Math.abs(now - gain)).toBeLessThan(0.002);
    before = v;
    gain = now;
  }
  expect(pace(0)).toBeCloseTo(6.6, 2);
  expect(pace(1e6)).toBeLessThan(23);
});

test("the helmet takes exactly one fall", () => {
  for (let seed = 900; seed < 940; seed++) {
    const round = rules(seed, false, 7);
    round.r.helmet = true;
    let saved = 0;
    let at = 0;
    while (!round.over && round.r.t < 60) {
      round.tick();
      for (const event of round.events.splice(0))
        if (event.kind === "saved") {
          saved++;
          at = round.r.t;
        }
    }
    expect(saved).toBe(1);
    expect(round.r.helmet).toBe(false);
    if (round.over) expect(round.r.t - at).toBeGreaterThan(0.9);
  }
});

test("paint doubles the points until it runs out", () => {
  const round = rules(70, false, 7);
  const plain = round.factor();
  round.r.paint = PAINT;
  expect(round.factor()).toBe(plain * 2);
  let time = 0;
  while (round.r.paint > 0 && time < 2 * PAINT) {
    round.r.safe = 1;
    round.tick();
    time += STEP;
  }
  expect(time).toBeCloseTo(PAINT, 1);
});

test("a balloon sets the robot down with time to react", () => {
  let jumps = 0;
  for (let seed = 500; seed < 520; seed++) {
    const round = rules(seed, false, 7);
    const { r } = round;
    for (let i = 0; i < 40 / STEP; i++) {
      if (!r.float && !r.boost && !r.air && Math.floor(r.t) % 6 === 5) {
        r.balloons = 1;
        round.jump();
      }
      const before = r.float;
      if (!r.float) r.safe = Math.max(r.safe, STEP * 2);
      round.tick();
      round.events.length = 0;
      if (!before || r.float || r.boost) continue;
      jumps++;
      expect(Math.min(9, ...ahead(round).filter((time) => time > r.safe))).toBeGreaterThan(0.3);
    }
  }
  expect(jumps).toBeGreaterThan(40);
});

test("a new round begins without anything from the last one", () => {
  const { r } = rules(1, false, 7);
  expect([r.helmet, r.balloons, r.paint, r.boost]).toEqual([false, 0, 0, null]);
});
