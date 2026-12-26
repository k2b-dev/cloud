import { expect, test } from "bun:test";
import { hash, nth } from "./math";
import { type GameEvent, type Gear, HELP, HELPERS, LONG, type Move, type Obstacle, type Robot, type Round, rules, STEP } from "./rules";

/** One of the three moves. A duck ends when the key is let go, so whoever ducks early holds it. */
const act = (round: Round, move: Move, hold = false) => {
  if (move === "side") round.side(1);
  else if (move === "jump") round.jump();
  else {
    round.duck();
    if (!hold) round.up();
  }
};

/** A round that goes on at `far`, at the speed of that place. The first second and a half are free. */
const begin = (seed: number, far: number) => {
  const round = rules(seed, false, 7);
  const { r } = round;
  r.d = far;
  r.v = round.pace(far);
  round.extend(far + 125);
  const start = far + r.v * 1.5;
  for (const list of [round.things, round.gaps]) while (list[0] && list[0].d < start) list.shift();
  return round;
};

/** An empty road at the speed of `far`, with one thing on it. The move is made `before` seconds ahead of its middle. */
const meet = (kind: Obstacle["kind"], before: number, move: Move, far = 300, prepare?: (round: Round) => void) => {
  const round = begin(5, far);
  const { r } = round;
  round.extend(far + 125 + r.v * 5);
  for (const list of [round.things, round.gaps, round.gifts]) list.length = 0;
  prepare?.(round);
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
  ...things.filter((o) => !o.gone && !o.duck && o.d > r.d).map((o) => (o.d - r.d) / r.v),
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
  const round = begin(seed, far);
  const { r } = round;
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
  round.r.paint = LONG.paint;
  expect(round.factor()).toBe(plain * 2);
  let time = 0;
  while (round.r.paint > 0 && time < 2 * LONG.paint) {
    round.r.safe = 1;
    round.tick();
    time += STEP;
  }
  expect(time).toBeCloseTo(LONG.paint, 1);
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

/** Somebody who has found something and then does nothing at all. */
const idle = (kind: Gear, seed: number, far: number, time: number) => {
  const round = begin(seed, far);
  const events: GameEvent[] = [];
  round.give(kind);
  while (!round.over && round.r.t < time) {
    round.gifts.length = 0;
    round.tick();
    events.push(...round.events.splice(0));
    if (events.some((e) => e.kind === "spent")) break;
  }
  return { round, events };
};

test("the snowball rolls over everything and falls apart where the road is free", () => {
  for (const far of [0, 400, 1500, 2600])
    for (let seed = 0; seed < 25; seed++) {
      const { round, events } = idle("snow", seed, far, 20);
      expect(round.over).toBe(false);
      expect(events).toContainEqual({ kind: "spent", what: "snow" });
      expect(round.r.t).toBeLessThan(LONG.snow + 2.5);
      expect(Math.min(9, ...ahead(round))).toBeGreaterThan(0.45);
      expect(events.filter((e) => e.kind === "stick").length).toBe(round.r.ball);
    }
});

test("the magic hat leaves nothing in the way as long as it is worn", () => {
  let ducks = 0;
  for (let seed = 0; seed < 40; seed++) {
    const { round, events } = idle("hat", seed, 2000, LONG.hat + 1);
    expect(round.over).toBe(false);
    expect(Math.min(9, ...ahead(round))).toBeGreaterThan(0.45);
    ducks += events.filter((e) => e.kind === "quack").length;
  }
  expect(ducks).toBeGreaterThan(100);
});

test("the watch slows the round down and lets go of it gently", () => {
  const { round } = idle("watch", 3, 0, 1);
  expect(round.speed()).toBeCloseTo(0.55, 2);
  expect(round.pace(round.r.d)).toBeCloseTo(round.r.v, 0);
  const free = rules(3, false, 7);
  let before = free.speed();
  expect(before).toBe(1);
  free.give("watch");
  while (free.r.watch > 0) {
    free.tick();
    free.things.length = free.gaps.length = 0;
    expect(Math.abs(free.speed() - before)).toBeLessThan(0.03);
    before = free.speed();
  }
  expect(before).toBeCloseTo(1, 1);
});

test("at each of three jumps with the horn the barriers run away, at the fourth they stay", () => {
  const horns = (n: number) => (round: Round) => {
    round.r.horn = n;
  };
  for (const kind of ["l", "h", "b"] as const)
    for (const before of [0.25, 0.7, 1.2]) expect(meet(kind, before, "jump", 300, horns(1)).fell).toBe(false);
  expect(meet("h", 0.25, "jump").fell).toBe(true);
  const round = rules(4, false, 7);
  round.give("horn");
  let heard = 0;
  while (round.r.t < 9) {
    round.things.length = round.gaps.length = round.gifts.length = 0;
    round.jump();
    round.tick();
    heard += round.events.splice(0).filter((e) => e.kind === "honk").length;
  }
  expect(heard).toBe(3);
  expect(round.r.horn).toBe(0);
});

test("the umbrella glides, hops on at every press, never too high, and only closes on the ground", () => {
  /** An empty road; the first jump is followed by another press every `beat` seconds. */
  const fly = (beat: number) => {
    const round = begin(5, 300);
    const { r } = round;
    round.give("umbrella");
    const from = r.t;
    let top = 0;
    let hops = 0;
    let pressed = 0;
    round.jump();
    do {
      if (r.umbrella > 0.1 && r.t - from >= beat * (pressed + 1)) {
        pressed++;
        round.jump();
      }
      round.things.length = round.gaps.length = round.gifts.length = 0;
      round.tick();
      hops += round.events.splice(0).filter((e) => e.kind === "gust").length;
      top = Math.max(top, r.y);
    } while (r.air && r.t - from < 20);
    return { top, hops, pressed, time: r.t - from, left: r.umbrella };
  };
  const glide = fly(99);
  expect(glide.hops).toBe(0);
  expect(glide.time).toBeGreaterThan(1);
  expect(glide.time).toBeLessThan(1.3);
  const once = fly(0.9);
  expect(once.hops).toBe(once.pressed);
  const often = fly(0.35);
  expect(often.hops).toBeGreaterThan(20);
  expect(often.top).toBeGreaterThan(1.9);
  expect(often.top).toBeLessThan(2.25);
  expect(often.time).toBeGreaterThan(LONG.umbrella - 0.2);
  expect(often.time).toBeLessThan(LONG.umbrella + 1.6);
});

/** Tries every key every six steps on copies of the robot, until one of them has come past `until`. */
const way = (round: Round, until: number) => {
  const keys: ((q: Robot) => void)[] = [
    () => {},
    (q) => round.side(-1, q),
    (q) => round.side(1, q),
    (q) => round.jump(q),
    (q) => {
      round.duck(q);
      round.up(q);
    },
  ];
  const seen = new Set<string>();
  const go = (q: Robot, n: number): number[] | null => {
    if (q.d > until) return [];
    const place = [
      n,
      q.lane,
      q.x * 3,
      q.y * 6,
      Math.sign(q.vy),
      q.duck * 6,
      Number(q.dive),
      Number(q.umbrella > 0),
      q.horn,
      q.balloons,
      q.float && 1,
    ];
    const key = place.map(Math.round).join();
    if (seen.has(key)) return null;
    seen.add(key);
    for (const [i, press] of keys.entries()) {
      const next = { ...q };
      press(next);
      for (let j = 0; j < 6 && !next.hit; j++) round.move(next);
      const rest = next.hit ? null : go(next, n + 1);
      if (rest) return [i, ...rest];
    }
    return null;
  };
  const found = go({ ...round.r }, 0);
  return found && { found, keys };
};

test.each([...HELPERS, "hat"] as const)("with %s in the hand every course stays passable", (kind) => {
  for (let seed = 0; seed < 24; seed++) {
    const round = begin(1000 + seed * 7, nth([0, 500, 1300, 2400], seed % 4));
    const { r } = round;
    let plan: ReturnType<typeof way> = null;
    for (let n = 0; r.t < 14; n++) {
      if (n % 720 === 60 + seed * 9) {
        round.give(kind);
        plan = null;
      }
      round.gifts.length = 0;
      if (n % 6 === 0) {
        if (!plan?.found.length) {
          const rows = [...new Set([...round.things, ...round.gaps].filter((o) => !o.gone && o.d > r.d).map((o) => o.d))].sort(
            (a, b) => a - b,
          );
          plan = way(round, (rows[2] ?? r.d + r.v) + 0.6);
          expect([seed, r.t, plan !== null]).toEqual([seed, r.t, true]);
          plan?.found.splice(8);
        }
        plan?.keys[plan.found.shift() ?? 0]?.(r);
      }
      round.tick();
      round.events.length = 0;
    }
    expect([seed, round.over]).toEqual([seed, false]);
  }
});

test("a new round begins without anything from the last one", () => {
  const { r } = rules(1, false, 7);
  expect([r.helmet, r.balloons, r.horn, r.boost]).toEqual([false, 0, 0, null]);
  expect([r.paint, r.watch, r.umbrella, r.snow, r.hat]).toEqual([0, 0, 0, 0, 0]);
});
