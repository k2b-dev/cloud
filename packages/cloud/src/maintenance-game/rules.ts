import { clamp, ease, hash, lerp, nth, TAU } from "./math";

/**
 * Lengths count in robot heights, times in seconds: `d` along the road, `x` across it, `y` above it. The rules always
 * advance in the same small step. Hills and bends are only for the eye.
 */
export const STEP = 1 / 120;
export const LANE = 1.45,
  GLIDE = 19;
export const JUMP = 7.5,
  FALL = 23,
  DIVE = 15,
  DUCK = 0.56,
  WISH = 0.18,
  LATE = 0.08;
/** Half the depth of a barrier, how close the robot may pass at its side, and how high it has to be above a low one. */
export const DEEP = 0.24,
  SIDE = 0.74,
  OVER = 0.34;
/**
 * What counts as close: how many seconds before the robot gets there it left the lane, ducked, or jumped. A jump counts
 * to the middle of what it crosses; one in good time starts 0.33 before it. Leaving a lane takes 0.09 from the key on.
 */
export const CLOSE: Record<Move, number> = { side: 0.24, duck: 0.2, jump: 0.22 };
/** Gifts: how long, how much faster than driving, how high spring and jetpack go, and the free road afterwards. */
export const LASTS = { battery: 4.4, spring: 5, jet: 5.6 },
  FAST = { battery: 1.5, spring: 1, jet: 1.75 },
  HOP = 3.1,
  FLY = 3,
  FREE = 1.9;
export type Move = "jump" | "side" | "duck";
/** What somebody presses: a side is one of two keys. */
export type Press = "left" | "right" | "jump" | "duck";
/** What can stand in a lane, see `PATTERNS`. */
export type Kind = "l" | "g" | "h" | "b";
export type Gift = "battery" | "spring" | "jet";
/** What helps for a while, and what the robot only wears for its looks. */
export type Helper = "helmet" | "balloons" | "paint" | "watch" | "umbrella" | "snow" | "horn" | "hat";
/** What runs out by itself. */
export type Timed = "paint" | "watch" | "umbrella" | "snow" | "hat";
export type Gear = Helper | "cap" | "goggles" | "propeller" | "crown";
export type TaskKind = "lamps" | "jump" | "near" | "boost" | "duck" | "row" | "far" | "smash";
/**
 * `seen` and `mine`: when it last was right ahead, and whether it ever was. `gone`: when it was knocked over, and which
 * `way`; `fled` ran away from the horn, `stuck` hangs on the snowball, `full` closed a gap. `duck`: when it became one.
 */
export type Obstacle = {
  d: number;
  lane: number;
  x: number;
  kind: Kind;
  seen: number;
  done: boolean;
  gone: number;
  way: number;
  tip: number;
  mine?: boolean;
  fled?: boolean;
  stuck?: boolean;
  full?: "snow" | "water";
  duck?: number;
};
/** A gap reaches from `a` to `b`. */
export type Gap = Obstacle & { a: number; b: number };
export type Lamp = { d: number; x: number; y: number; born?: number; got?: boolean };
export type Find<Name> = { d: number; lane: number; x: number; y: number; kind: Name; got: boolean };
/** A gift at work: from where to where, and for the spring where each hop starts and ends. */
export type Boost = { kind: Gift; from: number; to: number; y: number; v: number; hops: [number, number][]; warned: number };
export type Robot = Record<Timed, number> & {
  d: number;
  v: number;
  lane: number;
  x: number;
  vx: number;
  y: number;
  vy: number;
  t: number;
  air: boolean;
  jumped: boolean;
  since: number;
  duck: number;
  held: boolean;
  dive: boolean;
  wish: number;
  wait: number;
  moved: number;
  landed: number;
  hit: "" | "gap" | "barrier";
  boost: Boost | null;
  hop: number;
  ducked: number;
  safe: number;
  helmet: boolean;
  balloons: number;
  float: number;
  horn: number;
  /** How many things hang on the snowball. */
  ball: number;
  /** The umbrella has just hopped, the horn has just sounded. */
  gust: boolean;
  honk: boolean;
  at?: Obstacle | null;
};
type Task = { kind: TaskKind; goal: number; from: number; now: number };
export type Lesson = {
  d: number;
  lane: number;
  first: Move;
  what: Move;
  ways: number[];
  show: boolean;
  done: boolean;
  early: boolean;
  told?: boolean;
};
/** What happened since the last picture, for the eye and the ear. */
export type GameEvent =
  | { kind: "lamp" | "smash" | "near" | "stick" | "quack" | Gear; won: number; d: number; x: number; y: number; chain: number; how?: Move }
  | { kind: "land" | "hop"; impact: number }
  | { kind: "end"; what: Gift }
  | { kind: "warn"; what: Gift | Timed }
  | { kind: "spent"; what: Timed }
  | { kind: "gift"; what: Gift; d: number; x: number; y: number }
  | { kind: "lesson" | "helped" | "learned"; what: Move }
  | { kind: "mile" | "beyond"; d: number }
  | { kind: "task"; what: TaskKind; goal: number }
  | { kind: "pop" | "saved" | "fall" | "honk" | "gust" | "spell"; d: number; x: number; y: number };
/** The robot has picked something up that helps it or that it wears. */
export const isFind = (e: GameEvent): e is GameEvent & { kind: Gear; won: number } => GEAR.some((q) => q === e.kind);
/**
 * The speed at the start, how much it gains per second, and how far above the start that would end. From `KNEE` on, after
 * about a minute, it gives way and stays below `TOP`: far out the course gets hard by its patterns, not by speed.
 */
export const SLOW = 6.6,
  GAIN = 0.138,
  MORE = 21,
  KNEE = 14.5,
  TOP = 24;
/** What helps against a thing, and the bit that remembers that somebody can do it. */
export const HELP: Record<Kind, Move> = { l: "jump", g: "jump", h: "side", b: "duck" },
  BIT: Record<Move, number> = { jump: 1, side: 2, duck: 4 },
  ALL = 7;
/**
 * What the course may ask for, and from which distance on: one word per row, one letter per lane. „.“ free, „l“ low
 * barrier (jump), „b“ beam at head height (duck), „h“ high barrier (another lane), „g“ gap (jump, or another lane).
 * Nothing new arrives together with something else that is new.
 */
export const PATTERNS: [number, string][] = [
  [0, ".l."],
  [52, "ll."],
  [74, "lll"],
  [100, ".h."],
  [126, "h.h"],
  [152, "bbb"],
  [182, ".hh"],
  [210, "ggg"],
  [240, "lhb"],
  [276, "hhl"],
  [312, "h.. ..h"],
  [356, "bhb"],
  [400, "lll bbb"],
  [452, ".gg"],
  [500, "hh. .hh"],
  [560, "ghg"],
  [620, "h.h hbh"],
  [690, "ggg lhl"],
  [770, "bbb lll"],
  [850, "hh. h.h .hh"],
  [950, "lhh ggg"],
  [1060, "bhh hhb"],
  [1180, "hlh hbh hlh"],
  [1300, "h.h .h. h.h"],
  [1420, "lll bbb lll"],
  [1560, "hhl hlh lhh"],
  [1700, "ggg bbb ggg"],
  [1850, ".hh h.h hh. h.h"],
  [2000, "bhl lhb bhl"],
  [2200, "ghg hgh ghg"],
];

/** Small tasks, one after the other: what counts, the first goal, and how much more each time it comes round again. */
export const TASKS: [TaskKind, number, number][] = [
  ["lamps", 15, 25],
  ["jump", 4, 4],
  ["near", 2, 1],
  ["boost", 1, 1],
  ["duck", 2, 3],
  ["row", 15, 15],
  ["far", 500, 200],
  ["smash", 3, 2],
];
export const taskAt = (n: number): Task => {
  const [kind, goal, more] = nth(TASKS, n % TASKS.length);
  return { kind, goal: goal + more * Math.min(5, Math.floor(n / TASKS.length)), from: 0, now: 0 };
};
/** Every so often a gate stands over the road, and behind it another land begins. */
export const MILE = 500;
/**
 * What lies on the road now and then. It belongs to this round only. Everything in the first list helps in a way of its
 * own, and the robot shows how long: the helmet takes one fall, every balloon carries one big jump, the paint doubles all
 * points until its trail runs dry, the watch slows everything down, the umbrella glides and hops on in the air,
 * the snowball rolls up what stands in the way, and at every sound of the horn the barriers run away. The magic hat is
 * for long rounds: it turns what comes into rubber ducks. The rest is only for looks.
 */
export const HELPERS: Helper[] = ["helmet", "balloons", "paint", "watch", "umbrella", "snow", "horn"],
  GEAR: Gear[] = [...HELPERS, "hat", "cap", "goggles", "propeller", "crown"];
/** What runs out by itself, and after how many seconds. */
export const LONG: Record<Timed, number> = { paint: 10, watch: 4.5, umbrella: 9, snow: 7, hat: 8 },
  TIMED: Timed[] = ["paint", "watch", "umbrella", "snow", "hat"];
/**
 * How high a balloon carries, how fast an umbrella sinks, how strong its hops are and how high they lead, and how many
 * seconds ahead horn and hat reach.
 */
export const FLOAT = 2.4,
  SINK = 1.5,
  GUST = 6.2,
  ROOF = 2.2,
  LOUD = 1.35,
  SPELL = 1.3;

/**
 * One round. `r` is the robot; `things`, `gaps`, `lamps` and `gifts` are the course, which grows ahead of it.
 * `move` and the four actions only touch the robot they are given, so a test can look ahead with a copy.
 * `known` holds the moves somebody can do already, `done` counts the tasks solved so far, `far` is the longest way ever.
 */
type Counts = Record<Exclude<TaskKind, "far">, number>;
/** What a round shows to the page. `events` is emptied by whoever reads it. */
export type Round = {
  r: Robot;
  things: Obstacle[];
  gaps: Gap[];
  lamps: Lamp[];
  gifts: Find<Gift>[];
  finds: Find<Gear>[];
  events: GameEvent[];
  count: Counts;
  score: number;
  chain: number;
  best: number;
  hot: number;
  over: boolean;
  known: number;
  taught: number;
  lesson: Lesson | null;
  tempo: number;
  done: number;
  task: Task | null;
  mile: number;
  far: number;
  beyond: boolean;
  rise: (d: number) => number;
  bend: (d: number) => number;
  pace: (d: number) => number;
  extend: (to: number) => void;
  factor: () => number;
  move: (q: Robot) => void;
  side: (s: number, q?: Robot) => void;
  jump: (q?: Robot) => void;
  duck: (q?: Robot) => void;
  up: (q?: Robot) => void;
  press: (what: Press) => boolean;
  drop: (kind: Gear) => boolean;
  /** Something found on the road: what it does begins at once. */
  give: (kind: Gear) => void;
  /** How fast the time of the round runs: a lesson and the watch slow it down. */
  speed: () => number;
  tick: () => void;
};
const isGap = (o: Obstacle | Gap): o is Gap => o.kind === "g";
const isKind = (q: string): q is Kind => q in HELP;
export function rules(seed: number, calm: boolean, known = ALL, done = 0, far = 0): Round {
  let dice = seed >>> 0;
  const roll = (a: number, b: number) => {
    dice = (dice + 0x6d2b79f5) >>> 0;
    let h = Math.imul(dice ^ (dice >>> 15), 1 | dice);
    h = (h + Math.imul(h ^ (h >>> 7), 61 | h)) ^ h;
    return a + (((h ^ (h >>> 14)) >>> 0) / 4294967296) * (b - a);
  };
  const things: Obstacle[] = [],
    gaps: Gap[] = [],
    lamps: Lamp[] = [],
    gifts: Find<Gift>[] = [],
    finds: Find<Gear>[] = [],
    events: GameEvent[] = [],
    fresh = known !== ALL;
  let next = 28,
    reached = 0,
    before = -1,
    guide = 1;
  /* Every gift comes once before one comes again. */
  const all: Gift[] = ["battery", "spring", "jet"],
    bag = all.sort(() => roll(-1, 1));
  let giftAt = roll(140, 175),
    given = 0;
  /* What somebody cannot do yet comes first, one move after the other. */
  const lessons: [Move, string][] = [
      ["jump", ".l."],
      ["side", ".h."],
      ["duck", "bbb"],
    ],
    first = lessons.filter(([what]) => !(known & BIT[what])).map((q) => q[1]);

  /* ---- the shape of the road ---- */
  const waves: [number, number, number, number] = [roll(0, TAU), roll(0, TAU), roll(0, TAU), roll(0, TAU)],
    bends = calm ? 0.5 : 1;
  const begin = (d: number) => ease(clamp((d + 4) / 50, 0, 1));
  const rise = (d: number) => begin(d) * (1.75 * Math.sin(d / 31 + waves[0]) + 0.6 * Math.sin(d / 13.5 + waves[1]));
  const bend = (d: number) => begin(d) * bends * (9.5 * Math.sin(d / 52 + waves[2]) + 2.1 * Math.sin(d / 22 + waves[3]));

  /* ---- course ---- */
  const hard = (d: number) => 1 - Math.exp(-Math.max(0, d) / 560);
  const gentle = (d: number) => (fresh ? ease(clamp(1 - (d - 60) / 220, 0, 1)) : 0);
  /** The same gain in every second, until it runs out softly: no moment in which it suddenly gets fast. */
  const pace = (d: number) => {
    const s = Math.sqrt(SLOW * SLOW + 2 * GAIN * Math.max(0, d)) - SLOW;
    const v = SLOW + MORE * Math.tanh(s / MORE),
      room = TOP - KNEE;
    return (v < KNEE ? v : KNEE + room * Math.tanh((v - KNEE) / room)) * (calm ? 0.8 : 1);
  };
  const place = (lane: number) => (lane - 1) * LANE;
  const arc = (d: number, lane: number) => {
    const v = pace(d),
      whole = (2 * JUMP) / FALL;
    for (let i = 0; i < 5; i++) {
      const t = lerp(0.1, whole - 0.1, i / 4);
      lamps.push({ d: d + v * (t - whole / 2), x: place(lane), y: 0.5 + JUMP * t - (FALL / 2) * t * t });
    }
  };
  const line = (from: number, to: number, lane: number, y: number) => {
    const n = Math.max(2, Math.round((to - from) / 1.7));
    for (let i = 0; i <= n; i++) lamps.push({ d: lerp(from, to, i / n), x: place(lane), y });
  };
  /** One row across the road. The lamps show one good way through it, often the one next to the last. */
  function put(cells: string, d: number, lit: boolean) {
    const v = pace(d),
      ways = [0, 1, 2].filter((l) => cells[l] !== "h");
    ways.sort((a, b) => Math.abs(a - guide) + (cells[a] === "." ? 0 : 0.6) - Math.abs(b - guide) - (cells[b] === "." ? 0 : 0.6));
    guide = ways[0] ?? 1;
    [...cells].forEach((kind, lane) => {
      if (!isKind(kind)) return;
      const o: Obstacle = { d, lane, x: place(lane), kind, tip: 0, seen: -9, done: false, gone: 0, way: 0 };
      if (kind === "g") gaps.push({ ...o, a: d - v * 0.165, b: d + v * 0.165 });
      else things.push(o);
    });
    if (!lit) return;
    const kind = cells[guide];
    if (kind === "l" || kind === "g") arc(d, guide);
    else if (kind === "b") line(d - v * 0.16, d + v * 0.16, guide, 0.32);
    else line(d - v * 0.34, d + v * 0.12, guide, 0.5);
  }
  /** Grows the course up to `to` and forgets what lies behind. */
  function extend(to: number) {
    for (const list of [things, gaps, lamps, gifts, finds]) while (list[0] && list[0].d < r.d - 9) list.shift();
    if (next >= to) return;
    while (next < to) {
      if (next >= giftAt) {
        /* A free stretch with the gift in its middle; a few lamps lead to it. */
        guide = clamp(guide + Math.round(roll(-1.4, 1.4)), 0, 2);
        const v = pace(next),
          lane = guide;
        line(next + v * 0.25, next + v * 0.85, lane, 0.5);
        gifts.push({ d: next + v * 1.15, lane, x: place(lane), y: 0.62, kind: nth(bag, given++ % 3), got: false });
        next += v * 2.1;
        giftAt = next + v * roll(19, 27);
      }
      const k = hard(next);
      const school = first.shift();
      let i = reached;
      if (!school && reached + 1 < PATTERNS.length && next >= nth(PATTERNS, reached + 1)[0] + (fresh ? 45 : 0)) i = ++reached;
      else if (!school && reached)
        do i = Math.floor(roll(Math.max(1, reached - 8), reached + 1));
        while (i === before && reached > 2);
      before = i;
      const words = (school || nth(PATTERNS, i)[1]).split(" ");
      /* A single row may stand in any order; a longer pattern is only mirrored. */
      const order =
        !i || school
          ? [0, 1, 2]
          : words.length > 1
            ? roll(0, 1) < 0.5
              ? [0, 1, 2]
              : [2, 1, 0]
            : nth(
                [
                  [0, 1, 2],
                  [0, 2, 1],
                  [1, 0, 2],
                  [1, 2, 0],
                  [2, 0, 1],
                  [2, 1, 0],
                ],
                Math.floor(roll(0, 6)),
              );
      const lit = roll(0, 1) < 0.72 || !!school;
      words.forEach((word, n) => {
        if (n) next += pace(next) * lerp(1.15, 0.7, k);
        put(order.map((l) => word[l]).join(""), next, lit);
      });
      const rest = lerp(2.05, 0.62, k) * roll(0.94, 1.12) + gentle(next),
        v = pace(next);
      if (rest > 1.45 && lit && roll(0, 1) < 0.6) {
        guide = clamp(guide + Math.round(roll(-1.4, 1.4)), 0, 2);
        line(next + v * 0.62, next + v * (rest - 0.62), guide, 0.5);
      }
      next += v * rest;
    }
    lamps.sort((a, b) => a.d - b.d);
  }

  /* ---- robot ---- */
  const r: Robot = {
    d: 0,
    v: 0,
    lane: 1,
    x: 0,
    vx: 0,
    y: 0,
    vy: 0,
    t: 0,
    air: false,
    jumped: false,
    since: 9,
    duck: 0,
    held: false,
    dive: false,
    wish: 0,
    wait: 0,
    moved: 9,
    landed: -1,
    hit: "",
    boost: null,
    hop: 0,
    ducked: 0,
    safe: 0,
    helmet: false,
    balloons: 0,
    float: 0,
    paint: 0,
    watch: 0,
    umbrella: 0,
    snow: 0,
    hat: 0,
    horn: 0,
    ball: 0,
    gust: false,
    honk: false,
  };
  /** Every action is remembered until it can happen: the lane at once, a jump until the wheel is down, a duck too. */
  const side = (s: number, q = r) => {
    const to = clamp(q.lane + s, 0, 2);
    if (to === q.lane) q.vx += s * 3.2;
    else {
      q.lane = to;
      q.moved = 0;
    }
  };
  /** Whoever still learns may press a little too early: the jump then waits for the last good moment to start. */
  const jump = (q = r) => {
    q.wish = WISH;
    if (!gentle(q.d) || q.air) return;
    for (const o of [...things, ...gaps]) {
      const time = (o.d - q.d) / q.v;
      if (o.lane === q.lane && HELP[o.kind] === "jump" && time > 0.46 && time < 0.8) q.wait = time - 0.46;
    }
  };
  const duck = (q = r) => {
    if (flies(q.boost)) return;
    q.wish = 0;
    q.held = true;
    if (q.air) q.dive = true;
    else {
      if (q.duck <= 0) q.ducked = q.t;
      q.duck = DUCK;
    }
  };
  const letUp = (q = r) => {
    q.held = false;
  };
  /* Things and gaps stand in the order of the road, so nobody has to look further than the robot is. */
  const gapAt = (q: Robot) => {
    for (const g of gaps) {
      if (g.a > q.d) return false;
      if (!g.gone && q.d > g.a + 0.12 && q.d < g.b - 0.2 && Math.abs(q.x - g.x) < LANE * 0.42) return true;
    }
    return false;
  };
  /** Behind a row and with time to see the next one: here the snowball may fall apart. */
  const rest = (q: Robot) => {
    const free = (from: number, to: number) => to < q.d - 0.3 || from > q.d + q.v * 0.5;
    return things.every((o) => o.gone || free(o.d, o.d)) && gaps.every((o) => o.gone || free(o.a, o.b));
  };
  /* ---- gifts ---- */
  const flies = (b: Boost | null): b is Boost => !!b && b.kind !== "battery";
  /** The way of spring and jetpack is planned when they are taken: how high the robot is only depends on the place. */
  function height(b: Boost, d: number) {
    const late = b.y * Math.max(0, 1 - (d - b.from) / (b.v * 0.3)); // taken in the middle of a jump
    if (b.kind === "jet") return late + FLY * ease(clamp((d - b.from) / (b.v * 0.9), 0, 1)) * ease(clamp((b.to - d) / (b.v * 1.1), 0, 1));
    const h = b.hops.find((q) => d < q[1]),
      k = h ? (d - h[0]) / (h[1] - h[0]) : 0;
    return late + 4 * HOP * k * (1 - k);
  }
  function take(kind: Gift) {
    const v = pace(r.d) * FAST[kind],
      b: Boost = { kind, from: r.d, to: r.d + v * LASTS[kind], y: r.y, v, hops: [], warned: 0 };
    extend(r.d + v * 11);
    if (kind === "spring") {
      /* Each hop comes down where no row stands. */
      const rows = [...things, ...gaps].map((o) => o.d),
        room = (d: number) => Math.min(...rows.map((o) => Math.abs(o - d)), v * 0.22);
      let a = r.d;
      for (let i = 0; i < LASTS.spring; i++) {
        const e = [1, 0.94, 1.06, 0.88, 1.12, 0.82, 1.18].map((s) => a + v * s).reduce((x, y) => (room(y) > room(x) + 1e-6 ? y : x));
        b.hops.push([a, e]);
        a = e;
      }
      b.to = a;
    }
    /* After it the road stays free for a while, whatever stood there. */
    const end = b.to + pace(b.to) * FREE * FAST[kind],
      start = b.to - v * 0.3,
      high = flies(b),
      born = r.t,
      inside = (q: { d: number } | undefined, from: number) => !!q && q.d > from && q.d < end;
    for (const o of things) if (o.d > start && o.d < end) o.gone = r.t;
    for (let i = gaps.length; i--; ) if (inside(gaps[i], start)) gaps.splice(i, 1);
    for (let i = lamps.length; i--; ) if (inside(lamps[i], high ? r.d : start)) lamps.splice(i, 1);
    let lane = r.lane;
    const aside = () => (lane = lane === 1 ? (roll(0, 1) < 0.5 ? 0 : 2) : 1);
    if (kind === "spring")
      for (const [from, to] of b.hops) {
        for (let i = 0; i < 6; i++) {
          const k = lerp(0.15, 0.85, i / 5);
          lamps.push({ d: lerp(from, to, k), x: place(lane), y: 4 * HOP * k * (1 - k) + 0.5, born });
        }
        if (roll(0, 1) < 0.75) aside();
      }
    if (kind === "jet") {
      let from = lane,
        turn = r.d + v * 1.9;
      for (let d = r.d + v * 0.95; d < b.to - v * 1.05; d += v * 0.13) {
        if (d > turn + v * 0.45) {
          from = lane;
          aside();
          turn += v * 1.1;
        }
        lamps.push({ d, x: lerp(place(from), place(lane), ease(clamp((d - turn) / (v * 0.4), 0, 1))), y: FLY + 0.5, born });
      }
    }
    guide = lane;
    line(b.to + v * 0.45, b.to + v * 1.25, lane, 0.5);
    lamps.sort((p, q) => p.d - q.d);
    Object.assign(r, { boost: b, duck: 0, dive: false, held: false, wish: 0, hop: 0, float: 0, snow: 0 });
    g.lesson = null;
    g.tempo = 1;
  }
  /** A balloon carries the robot high and far, and sets it down where the road ahead is free the longest. */
  function soar(q: Robot) {
    const rows = [...things, ...gaps].filter((o) => !o.gone).map((o) => o.d);
    let best = -1,
      long = 1;
    for (let time = 0.85; time < 1.6; time += 0.05) {
      const d = q.d + q.v * time,
        next = Math.min(0.9, ...rows.filter((o) => o > d).map((o) => (o - d) / q.v)),
        last = Math.min(0.2, ...rows.filter((o) => o <= d).map((o) => (d - o) / q.v));
      const room = last < 0.2 ? last : next;
      if (room > best + 1e-6) {
        best = room;
        long = time;
      }
    }
    q.balloons--;
    q.float = (8 * FLOAT) / (long * long);
    q.vy = (4 * FLOAT) / long;
  }
  function move(q: Robot) {
    q.t += STEP;
    if (q.safe > 0) q.safe -= STEP;
    /* The last glide under the umbrella always ends well, and the snowball carries the robot until there is a good place. */
    for (const n of TIMED) {
      if (q[n] > STEP) q[n] -= STEP;
      else if (q[n] > 0) {
        if (n === "umbrella" && q.air) q.safe = 0.35;
        else if (n !== "snow" || rest(q)) {
          q[n] = 0;
          if (n === "snow") q.safe = 0.35;
        }
      }
    }
    const firm = q.safe > 0 || q.snow > 0;
    q.since += STEP;
    q.moved += STEP;
    q.landed = -1;
    if (q.wait > 0) q.wait -= STEP;
    else q.wish -= STEP;
    if (q.boost && q.d >= q.boost.to) {
      if (flies(q.boost)) {
        q.landed = 5;
        q.y = q.vy = 0;
        q.air = q.jumped = false;
      }
      q.boost = null;
    }
    const b = q.boost,
      fast = b && FAST[b.kind] > 1,
      want = pace(q.d) * (b ? FAST[b.kind] : 1);
    q.v += (want - q.v) * STEP * (fast || q.v < want * 0.8 || q.v > want * 1.1 ? 3 : 1);
    q.d += q.v * STEP;
    q.vx += ((place(q.lane) - q.x) * GLIDE * GLIDE - q.vx * GLIDE * 2) * STEP;
    q.x += q.vx * STEP;
    if (flies(b)) {
      const y = height(b, q.d),
        hop = b.hops.findIndex((h) => q.d < h[1]);
      if (hop > q.hop) {
        q.hop = hop;
        q.landed = 7;
      }
      q.vy = (y - q.y) / STEP;
      q.y = y;
      q.air = true;
      q.jumped = false;
      return;
    }
    /* The battery jumps over gaps on its own. */
    if (b && !q.air && gaps.some((g) => g.a > q.d && g.a - q.d < q.v * 0.07 && Math.abs(q.x - g.x) < SIDE)) q.wish = WISH;
    if (q.duck > 0 && !(q.held && q.duck < STEP * 2)) q.duck -= STEP;
    if (q.air) {
      q.vy -= (q.float || FALL) * STEP;
      if (q.umbrella && !q.float) q.vy = Math.max(q.vy, -SINK);
      if (q.dive) q.vy = Math.min(q.vy, -DIVE);
      q.y += q.vy * STEP;
      if (q.y <= 0) {
        if (!b && !q.float && !firm && (gapAt(q) || q.y < -0.3)) {
          if (q.y < -0.34) q.hit = "gap";
        } else {
          q.landed = -q.vy;
          q.y = q.vy = 0;
          q.air = false;
          if (q.float) {
            q.float = 0;
            q.safe = 0.35;
          }
          if (q.dive) {
            q.dive = false;
            q.duck = DUCK;
            q.ducked = q.t;
          }
        }
      }
    } else if (!b && !firm && gapAt(q)) {
      q.air = true;
      q.jumped = false;
      q.since = 0;
      q.vy = 0;
      q.duck = 0;
    }
    /* Under the umbrella every press is another hop, until its time is over. */
    const again = q.umbrella > STEP && q.air && q.vy < 2 && !q.dive && !q.float;
    if (q.wish > 0 && q.wait <= 0 && !q.hit && (again || !q.air || (!q.jumped && q.since < LATE))) {
      q.vy = again ? Math.min(GUST, Math.sqrt(2 * FALL * Math.max(0.05, ROOF - q.y))) : JUMP;
      q.y = Math.max(0, q.y);
      q.air = q.jumped = true;
      q.since = q.wish = q.duck = 0;
      q.dive = false;
      q.gust = again;
      if (!again && q.balloons && !b) soar(q);
      if (!again && q.horn && !b && !q.snow) {
        q.horn--;
        q.honk = true;
      }
    }
    if (b || q.float || firm) return;
    const kind = 1 - 0.6 * gentle(q.d),
      deep = DEEP * kind,
      low = OVER * kind;
    for (const o of things) {
      if (o.d > q.d + deep) break;
      if (o.gone || o.duck || o.d < q.d - deep || Math.abs(o.x - q.x) > SIDE) continue;
      /* Only hops under the umbrella go over a beam or a high barrier. */
      if (o.kind === "l" ? q.y < low : o.kind === "b" ? (q.duck <= 0 || q.y > 0.2) && q.y < 1.45 : q.y < 1.7) {
        q.hit = "barrier";
        q.at = o;
      }
    }
  }

  /* ---- points ---- */
  const count: Counts = { lamps: 0, near: 0, boost: 0, smash: 0, duck: 0, jump: 0, row: 0 };
  const g: Round = {
    r,
    things,
    gaps,
    lamps,
    gifts,
    finds,
    events,
    rise,
    bend,
    pace,
    extend,
    move,
    side,
    jump,
    duck,
    up: letUp,
    score: 0,
    chain: 0,
    best: 0,
    hot: 0,
    over: false,
    count,
    known,
    taught: 0,
    lesson: null,
    tempo: 1,
    done,
    task: taskAt(done),
    mile: MILE,
    far,
    beyond: false,
    factor,
    press,
    drop,
    give,
    speed,
    tick,
  };
  function factor() {
    return (1 + Math.min(4, Math.floor(g.chain / 6))) * (r.paint > 0 ? 2 : 1);
  }
  const earn = (
    kind: "lamp" | "smash" | "near" | "stick" | "quack" | Gear,
    points: number,
    links: number,
    d: number,
    x: number,
    y: number,
    how?: Move,
  ) => {
    g.chain += links;
    g.best = Math.max(g.best, g.chain);
    g.hot = 4;
    const won = points * g.factor();
    g.score += won;
    events.push({ kind, won, d, x, y, chain: g.chain, how });
  };
  let had: Boost | null = null,
    floating = 0;
  const left: Record<Timed, number> = { paint: 0, watch: 0, umbrella: 0, snow: 0, hat: 0 };
  function give(kind: Gear) {
    if (kind === "helmet") r.helmet = true;
    else if (kind === "balloons" || kind === "horn") r[kind] = 3;
    else for (const n of TIMED) if (n === kind) r[n] = LONG[n];
    if (kind !== "snow") return;
    r.ball = 0;
    g.lesson = null;
    g.tempo = 1;
  }
  function speed() {
    return g.tempo * (1 - 0.45 * ease(clamp(Math.min((LONG.watch - r.watch) / 0.25, r.watch / 0.4), 0, 1)));
  }
  const near = (o: Obstacle, q: number) => Math.abs(o.d - r.d) < q && Math.abs(o.x - r.x) < SIDE;
  /** What snowball, horn and magic hat do to the things on the road. */
  function wonders() {
    if (r.honk) {
      r.honk = false;
      events.push({ kind: "honk", d: r.d, x: r.x, y: r.y });
      for (const o of things)
        if (!o.gone && o.d > r.d - 0.2 && o.d < r.d + r.v * LOUD) {
          o.gone = r.t;
          o.fled = true;
          o.way = o.lane - 1 || (hash(o.d | 0, 78) < 0.5 ? -1 : 1);
        }
    }
    if (r.gust) {
      r.gust = false;
      events.push({ kind: "gust", d: r.d, x: r.x, y: r.y });
    }
    if (r.hat)
      for (const o of [...things, ...gaps]) {
        if (o.gone || o.duck || o.d < r.d - 1 || o.d > r.d + r.v * SPELL) continue;
        if (isGap(o)) {
          o.gone = r.t;
          o.full = "water";
        } else o.duck = r.t;
        events.push({ kind: "spell", d: o.d, x: o.x, y: 0.5 });
      }
    /* The ball takes along what it touches, every piece for a little more, and fills the gaps it rolls over. */
    if (r.snow && !r.boost)
      for (const o of [...things, ...gaps]) {
        if (o.gone || (isGap(o) ? o.a > r.d + 0.3 || o.b < r.d || Math.abs(o.x - r.x) > SIDE : !near(o, 0.55))) continue;
        o.gone = r.t;
        if (isGap(o)) {
          o.full = "snow";
          continue;
        }
        o.stuck = true;
        r.ball++;
        count.smash++;
        earn("stick", 10 + 5 * Math.min(r.ball, 10), 1, o.d, o.x, 0.6);
      }
    for (const o of things)
      if (o.duck && !o.gone && near(o, 0.55) && r.y < 0.9) {
        o.gone = r.t;
        o.way = o.lane - 1 || (o.x < r.x ? -1 : 1);
        earn("quack", 25, 1, o.d, o.x, 0.6);
      }
    for (const n of TIMED) {
      if (left[n] && !r[n]) events.push({ kind: "spent", what: n });
      else if (r[n] && r[n] < 1.26 && Math.floor(r[n] / 0.42) < Math.floor(left[n] / 0.42)) events.push({ kind: "warn", what: n });
      left[n] = r[n];
    }
  }
  function judge() {
    g.score += r.v * STEP * 1.5;
    if (floating && !r.float) events.push({ kind: "pop", d: r.d, x: r.x, y: r.y });
    floating = r.float;
    if (g.hot > 0) {
      g.hot -= STEP;
      if (g.hot <= 0) g.chain = count.row = 0;
    }
    if (r.landed >= 0) events.push({ kind: r.boost ? "hop" : "land", impact: r.landed });
    const b = r.boost;
    if (had && !b) events.push({ kind: "end", what: had.kind });
    had = b;
    if (b && (b.to - r.d) / r.v < 1.3 - b.warned * 0.42 && b.warned < 3) {
      b.warned++;
      events.push({ kind: "warn", what: b.kind });
    }
    for (const q of gifts) {
      if (q.got || b || Math.abs(q.d - r.d) > 0.6 || Math.abs(q.x - r.x) > SIDE || Math.abs(q.y - r.y - 0.5) > 1) continue;
      q.got = true;
      count.boost++;
      take(q.kind);
      events.push({ kind: "gift", what: q.kind, d: q.d, x: q.x, y: q.y });
      break;
    }
    for (const q of finds) {
      if (q.got || Math.abs(q.d - r.d) > 0.6 || Math.abs(q.x - r.x) > SIDE || Math.abs(q.y - r.y - 0.5) > 1.2) continue;
      q.got = true;
      earn(q.kind, 50, 2, q.d, q.x, q.y);
      give(q.kind);
    }
    wonders();
    /* What touches the protected robot flies aside. */
    if (b || r.float || r.safe > 0)
      for (const o of things) {
        if (o.gone || Math.abs(o.d - r.d) > 0.55 || Math.abs(o.x - r.x) > SIDE || r.y > (o.kind === "l" ? 0.7 : 1.7)) continue;
        o.gone = r.t;
        o.way = Math.sign(o.x - r.x) || 1;
        if (o.lane !== 1) o.way = o.lane - 1;
        count.smash++;
        earn("smash", 15, 1, o.d, o.x, 0.6);
      }
    const pulls = b && b.kind === "battery";
    for (const l of lamps) {
      if (l.d > r.d + (pulls ? 9 : 1)) break;
      /* The battery is charged: lamps from every lane come to it. */
      if (pulls && !l.got && l.d > r.d - 0.6) {
        l.x += (r.x - l.x) * STEP * 15;
        l.y += (r.y + 0.5 - l.y) * STEP * 15;
      }
      if (l.got || Math.abs(l.d - r.d) > 0.55 || Math.abs(l.x - r.x) > 0.72 || Math.abs(l.y - r.y - (r.duck > 0 ? 0.32 : 0.5)) > 0.72)
        continue;
      l.got = true;
      count.lamps++;
      count.row++;
      earn("lamp", 10, 1, l.d, l.x, l.y);
    }
    /*
     * Close counts in three ways: beside something that stood right ahead until a moment ago, over it after a late jump,
     * and under it after a late duck.
     */
    for (const o of [...things, ...gaps]) {
      const gap = isGap(o) ? o : null,
        start = gap ? gap.a : o.d;
      if (o.done || o.gone || o.duck || b || start > r.d + r.v * 1.2) continue;
      const beside = Math.abs(o.x - r.x) > SIDE;
      if (!beside && start > r.d) {
        o.mine = true;
        o.seen = r.t;
      }
      if ((gap && !beside ? gap.b : start + DEEP) > r.d) continue;
      o.done = true;
      const help = beside ? "side" : r.y > 1 ? "jump" : HELP[o.kind];
      if (!beside) used(help);
      else if (o.mine) made("side");
      const since = help === "side" ? r.t - o.seen : help === "duck" ? r.t - r.ducked : r.since;
      if (r.float || r.safe > 0 || r.snow || g.lesson) continue;
      if (since - (r.d - (help === "jump" ? o.d : start)) / r.v < CLOSE[help]) {
        count.near++;
        earn("near", 25, 2, r.d, o.x, 1, help);
      }
    }
    if (r.d >= g.mile) {
      events.push({ kind: "mile", d: g.mile });
      g.mile += MILE;
    }
    if (far && !g.beyond && r.d >= far) {
      g.beyond = true;
      events.push({ kind: "beyond", d: far });
    }
  }
  const used = (what: Move) => {
    if (what !== "side") count[what]++;
    made(what);
  };
  /** Somebody can do a move once it has really helped against something, not before. */
  function made(what: Move) {
    if (g.known & BIT[what]) return;
    g.known |= BIT[what];
    events.push({ kind: "learned", what });
  }

  /* ---- tasks and finds ---- */
  let taskFrom = 0;
  function quest() {
    let q = g.task;
    const have = (kind: TaskKind) => (kind === "far" ? r.d : count[kind]);
    if (!q) {
      if (r.t < taskFrom) return;
      q = g.task = taskAt(g.done);
      q.from = have(q.kind);
    }
    if (q.kind === "row" && !count.row) q.from = 0;
    q.now = clamp(Math.floor(have(q.kind) - q.from), 0, q.goal);
    if (q.now < q.goal) return;
    g.done++;
    g.task = null;
    taskFrom = r.t + 3.5;
    events.push({ kind: "task", what: q.kind, goal: q.goal });
  }
  /** Puts something rare on the road, out of sight and where nothing stands close by. The course stays as it is. */
  function drop(kind: Gear) {
    const v = pace(r.d),
      free = (d: number) =>
        [...things, ...gaps].every((o) => o.gone || Math.abs(o.d - d) > v * 0.36) && gifts.every((o) => Math.abs(o.d - d) > v);
    for (let d = r.d + 46; d < r.d + 112; d += 1.3)
      if (free(d)) {
        const lane = Math.floor(hash(seed + (d | 0), 77) * 3);
        finds.push({ d, lane, x: place(lane), y: 0.62, kind, got: false });
        for (let i = lamps.length; i--; ) {
          const l = lamps[i];
          if (l && Math.abs(l.d - d) < 1.2 && l.x === place(lane)) lamps.splice(i, 1);
        }
        return true;
      }
    return false;
  }
  /* ---- learning ---- */
  /** What stands in a lane at this distance. */
  const cell = (d: number, lane: number) => [...things, ...gaps].find((o) => o.d === d && o.lane === lane && !o.gone && !o.duck);
  /**
   * The first thing of a kind slows time down until it all but stands still at the last good moment, and waits for the
   * right key. The lesson is over when the row is passed. Every kind comes once in a round.
   */
  function teach() {
    let l = g.lesson;
    if (!l) {
      if ((g.known | g.taught) === ALL || r.boost || r.snow) return;
      const q = [...things, ...gaps].find((o) => o.lane === r.lane && !o.gone && !o.duck && o.d > r.d && o.d - r.d < r.v * 0.95);
      if (!q || (g.known | g.taught) & BIT[HELP[q.kind]]) return;
      l = g.lesson = { d: q.d, lane: r.lane, first: HELP[q.kind], what: HELP[q.kind], ways: [], show: false, done: false, early: false };
    }
    const time = (l.d - r.d) / r.v,
      q = cell(l.d, r.lane);
    if (time < -0.1) {
      if (r.lane !== l.lane) made("side");
      g.lesson = null;
      g.tempo = 1;
      return;
    }
    /* In another lane something else may stand. What somebody can do already needs no sign. */
    const able = !!q && HELP[q.kind] !== l.first && ((g.known | g.taught) & BIT[HELP[q.kind]]) !== 0;
    /* Once the way is free the sign stays as it is, so the pressed key is seen going down. */
    if (q && !able) {
      l.what = HELP[q.kind];
      l.ways = [-1, 1].filter((s) => [r.lane + s, r.lane + 2 * s].some((to) => to >= 0 && to <= 2 && cell(l.d, to)?.kind !== "h"));
    }
    if (l.show) g.taught |= BIT[l.what];
    if (time < 0.62 && !l.show && q && !able) {
      l.show = true;
      events.push({ kind: "lesson", what: l.what });
    }
    if (l.early && time < 0.5) {
      l.early = false;
      jump();
    }
    const over = r.y + r.vy * time - (FALL / 2) * time * time;
    l.done =
      !q ||
      able ||
      l.early ||
      (l.what === "jump" ? r.wish > 0 || (r.air && (q.kind === "g" || over > OVER)) : l.what === "duck" && r.duck > time);
    if (l.done && l.show && !l.told) {
      l.told = true;
      events.push({ kind: "helped", what: l.what });
    }
    g.tempo = l.done ? Math.min(1, Math.max(g.tempo, 0.4) + STEP * 5) : clamp((time - 0.3) / 0.55, 0.035, 1);
  }
  /** A key or a stroke. In a lesson only what helps counts; false means „not this one“. */
  function press(what: Press) {
    const l = g.lesson,
      way = what === "left" ? -1 : what === "right" ? 1 : 0;
    if (l && !l.done) {
      const time = (l.d - r.d) / r.v;
      if (way ? !l.ways.includes(way) : what !== l.what) return false;
      if (what === "jump" && time > 0.5) {
        l.early = true;
        return true;
      }
      if (what === "duck") {
        duck();
        r.duck = Math.max(DUCK, time + 0.3);
        return true;
      }
    }
    if (way) side(way);
    else if (what === "jump") jump();
    else duck();
    return true;
  }
  /** After the fall: bounce back and sit down, or drop into the gap and look out of it. */
  function tumble() {
    r.t += STEP;
    r.since += STEP;
    if (r.hit === "gap") {
      const hole = gaps.find((q) => Math.abs(q.x - r.x) < LANE * 0.6 && r.d > q.a - 1 && r.d < q.b + 1);
      if (hole) r.d = clamp(r.d, hole.a + 0.5, hole.b - 0.45);
      r.x += (place(r.lane) - r.x) * STEP * 8;
      const deep = r.since < 0.5 ? -2 : -0.72;
      r.y += (deep - r.y) * STEP * (r.since < 0.5 ? 9 : 7);
      return;
    }
    r.d += r.v * STEP;
    r.v *= 1 - STEP * 3.2;
    r.vy -= FALL * STEP;
    r.y += r.vy * STEP;
    if (r.y < 0) {
      r.y = 0;
      r.vy = r.vy < -1.5 ? r.vy * -0.36 : 0;
    }
  }
  /** The helmet takes the blow: what stood in the way flies aside, and the robot hops on. Out of a gap it bounces up. */
  function saved() {
    r.helmet = false;
    r.safe = 1.1;
    r.at = null;
    if (r.hit === "gap") Object.assign(r, { y: 0, vy: JUMP, air: true, jumped: true, since: 0, dive: false });
    r.hit = "";
    events.push({ kind: "saved", d: r.d, x: r.x, y: r.y });
  }
  function tick() {
    if (g.over) return tumble();
    extend(r.d + 125);
    teach();
    move(r);
    if (r.hit && r.helmet) saved();
    judge();
    quest();
    if (!r.hit) return;
    g.over = true;
    g.lesson = null;
    g.tempo = 1;
    r.duck = r.since = 0;
    if (r.at) {
      r.at.tip = 1;
      r.v = -3.6;
      r.vy = 3.4;
    }
    events.push({ kind: "fall", d: r.d, x: r.x, y: r.y });
  }
  return g;
}
