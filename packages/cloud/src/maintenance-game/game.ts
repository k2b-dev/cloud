import { clamp, ease, hash, lerp, noise, nth, spring, TAU, toward } from "./math";
import type { MaintenanceGameTexts } from "./messages";
import {
  ALL,
  type Find,
  type Gap,
  type Gear,
  type Gift,
  HELPERS,
  type Helper,
  isFind,
  LANE,
  type Lamp,
  type Lesson,
  LONG,
  MILE,
  type Move,
  type Obstacle,
  type Press,
  rules,
  STEP,
  type TaskKind,
  type Timed,
} from "./rules";
import { type Colour, colours, css, heavens, mix, ORANGE, SCENES, type SceneName, tone, WHITE } from "./sky";
import { band } from "./sound";
import { GAME_CSS } from "./style";
import { LUGS, lugAngle, rolled } from "./wheel";

export type MaintenanceGameOptions = {
  /** The element the game covers; the page gives it its place and size. The robot starts 72 px above its lower edge. */
  host: HTMLElement;
  /** The title. It stays on screen during a round, and nothing bright is drawn behind it. */
  anchor: () => Element | null;
  t: MaintenanceGameTexts;
  /** Whether the page shows its dark theme right now. */
  dark: () => boolean;
  /** Somebody left the round. The game has removed itself, and the page offers it again. */
  onLeave: () => void;
  /** The update is over and the person is done. The game has removed itself, and the page may reload. */
  onFinish: () => void;
};
export type MaintenanceGameController = {
  /** The update is over. The round goes on; its end says so, and the way out calls `onFinish` instead of `onLeave`. */
  updated: () => void;
  /** Leaves like Escape does: the world rolls back, then `onLeave` or `onFinish` follows. */
  leave: () => void;
  /** Ends everything at once and removes the game. Neither `onLeave` nor `onFinish` follows. */
  stop: () => void;
};

type Mode = "idle" | "run" | "pause" | "over";
type Mood = "" | "wide" | "happy" | "dizzy" | "blink";
type Fill = string | CanvasGradient;
/** A place on the screen: x, y, pixels per robot height, distance from the robot. */
type Place = [x: number, y: number, k: number, z: number];
/** A place in the middle of the road, with its distance from the start. */
type Spot = [x: number, y: number, k: number, z: number, d: number];
/** A place on a ridge: x, y, and where on the ridge it is. */
type Peak = [x: number, y: number, u: number];
type Ridge = { list: Peak[]; at: (u: number) => Peak; from: number; to: number };
type Guest = { kind: Visitor; s: number; from: number; n: number; u: number; d: number };
type Visitor = keyof typeof STAYS;
/** Something in the world, drawn from far to near. */
type Add = (d: number, draw: () => void) => void;
type Speck = {
  d: number;
  x: number;
  y: number;
  vd: number;
  vx: number;
  vy: number;
  life: number;
  fade: number;
  r: number;
  colour: Colour;
  light: boolean;
};
type Note = { text: string; side: number; t: number; big: boolean; near?: boolean; colour: Colour };
type Box = [left: number, top: number, right: number, bottom: number];

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, name: string, parent: Element): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = name;
  if (e instanceof HTMLButtonElement) e.type = "button";
  parent.append(e);
  return e;
};
/** Without a canvas there is no game: the page then says that it could not start. */
const brush = (canvas: HTMLCanvasElement) => {
  const x = canvas.getContext("2d");
  if (!x) throw new Error("This browser cannot draw the game.");
  return x;
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** A number out of the browser's memory; whatever is missing or broken counts as 0. */
const whole = (v: unknown, most: number) => (typeof v === "number" && Number.isFinite(v) ? clamp(Math.floor(v), 0, most) : 0);
const number = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "\u202f");
const DRAWN = {
  left: "M19 12H5M11 6l-6 6l6 6",
  right: "M5 12h14M13 6l6 6l-6 6",
  duck: "M12 5v14M6 13l6 6l6 -6",
  quiet: "M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM16 9.5l5 5M21 9.5l-5 5",
  loud: "M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11",
  lamps: "M9 18h6M10 21h4M8.5 15a6 6 0 1 1 7 0v1.5h-7z",
  jump: "M4 19c1 -10 11 -13 15 -5M19.5 8.5v5.5h-5.5",
  near: "M4 5v14M20 5v14M7.5 12h9M10 9.5l-2.5 2.5l2.5 2.5M14 9.5l2.5 2.5l-2.5 2.5",
  boost: "M13 3l-7 11h5l-1 7l7 -11h-5z",
  row: "M5 12h.01M12 12h.01M19 12h.01",
  far: "M6 21v-17M6 5h12l-3 3.5l3 3.5h-12",
  smash: "M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8",
  done: "M5 12.5l4.5 4.5l9.5 -10",
  sides: "M8 8l-4 4l4 4M4 12h16M16 8l4 4l-4 4",
  help: "M9 9a3 3 0 1 1 4.2 2.8c-.8 .4 -1.2 1 -1.2 2.2M12 17.5v.01",
  hand: "M9 12.5V4.6a1.6 1.6 0 0 1 3.2 0v6.2l5.3 1a2.4 2.4 0 0 1 1.9 2.6l-.5 4.1a4 4 0 0 1 -4 3.5h-2.7a5 5 0 0 1 -3.9 -1.9l-3.6 -4.6a1.5 1.5 0 0 1 2.2 -2z",
};
const drawn = (name: keyof typeof DRAWN) => {
  const NS = "http://www.w3.org/2000/svg",
    s = document.createElementNS(NS, "svg"),
    p = document.createElementNS(NS, "path");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  p.setAttribute("d", DRAWN[name]);
  s.append(p);
  return s;
};
/** Who comes by, and for how many seconds. */
const STAYS = { birds: 13, balloon: 34, deer: 30, train: 15, secret: 11, bats: 11, fireflies: 15 };
/** Half the road, how far ahead the ground and the things on it are drawn. */
const ROAD = LANE * 1.5 + 0.2,
  FAR = 80,
  AHEAD = 118;
/** The robot on the quiet page: its size and the room below its wheel. On the road it is a bit larger. */
const SMALL = 50,
  FOOT = 72,
  BODY = 1.14;

/**
 * Starts the game in `o.host` at once and unrolls the world around the robot. There is one game per page. Everything it
 * needs lives in here and ends with `stop`; nothing runs before it starts or after it is gone.
 */
export const startMaintenanceGame = (o: MaintenanceGameOptions): MaintenanceGameController => {
  const t = o.t,
    RECORD = "k2b-mini-game-record",
    STATE = "k2b-mini-game-state",
    SOUND = "k2b-mini-game-sound";
  const CALM = matchMedia("(prefers-reduced-motion: reduce)").matches,
    TOUCH = matchMedia("(pointer: coarse)").matches;
  const root = document.documentElement;
  /** Everything the game listens to outside its own layer ends with this. */
  const ends = new AbortController(),
    { signal } = ends;
  const load = (k: string) => {
    try {
      return whole(Number(localStorage.getItem(k)), 1e9);
    } catch {
      return 0;
    }
  };
  /** In a private window nothing is kept: the record then lives as long as the round. */
  const store = (k: string, v: number | string) => {
    try {
      localStorage.setItem(k, String(v));
    } catch {
      /* as above */
    }
  };
  /** What this browser remembers: moves really made, longest way and tasks done. What was found belongs to its round only. */
  const mine = (() => {
    let q: Record<string, unknown> = {};
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(STATE) ?? "null");
      if (isRecord(kept)) q = kept;
    } catch {
      /* broken or not allowed: begin again */
    }
    return { known: whole(q.known, 255) & ALL, far: whole(q.far, 1e6), done: whole(q.done, 1e6) };
  })();
  const save = () => store(STATE, JSON.stringify(mine));

  /* ---- layer ---- */
  /* A sheet made in the script needs no nonce, so the game runs on every page as it is. */
  const canvas = document.createElement("canvas"),
    x = brush(canvas),
    sheet = new CSSStyleSheet();
  sheet.replaceSync(GAME_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const layer = make("div", "mini-game", o.host);
  layer.tabIndex = -1;
  layer.setAttribute("role", "group");
  layer.setAttribute("aria-label", t.name);
  layer.append(canvas);
  canvas.setAttribute("aria-hidden", "true");
  const say = make("span", "mini-game-sr", layer);
  say.setAttribute("role", "status");
  const stand = make("div", "mini-game-score", layer);
  stand.setAttribute("aria-hidden", "true");
  const points = make("b", "", stand),
    times = make("i", "", stand),
    best = make("span", "", stand);
  /* The small task: a sign, what to do, and how far it is, as marks like those between the lanes. */
  const job = make("div", "mini-game-task", layer),
    jobSign = make("span", "", job),
    jobText = make("span", "mini-game-what", job),
    jobBar = make("i", "mini-game-marks", job),
    jobFill = make("i", "", jobBar),
    jobNow = make("b", "", job);
  job.setAttribute("aria-hidden", "true");
  const helpB = make("button", "mini-game-button mini-game-ask", layer),
    soundB = make("button", "mini-game-button mini-game-sound", layer),
    exitB = make("button", "mini-game-button mini-game-exit", layer);
  helpB.append(drawn("help"));
  helpB.setAttribute("aria-label", t.help);
  helpB.title = t.help + (TOUCH ? "" : " (H)");
  exitB.setAttribute("aria-label", t.exit);
  exitB.title = t.exit + " (Esc)";
  /* Signs: the keys that help now, or a finger that shows the stroke. They follow the robot. */
  const tip = make("div", "mini-game-sign", layer);
  tip.setAttribute("aria-hidden", "true");
  /** All moves at a glance: the first seconds of every round, and whenever somebody asks. */
  const help = make("div", "mini-game-help", layer),
    ways: [Move, HTMLElement][] = [];
  help.setAttribute("aria-hidden", "true");
  const MOVES: [Move, (keyof typeof DRAWN)[], keyof typeof DRAWN][] = [
    ["side", ["left", "right"], "sides"],
    ["jump", [], "hand"],
    ["duck", ["duck"], "duck"],
  ];
  for (const [what, keys, sign] of MOVES) {
    const e = make("div", "", help),
      caps = make("span", "", e);
    ways.push([what, e]);
    if (TOUCH) caps.append(drawn(sign));
    else if (keys.length) for (const k of keys) make("kbd", "", caps).append(drawn(k));
    else make("kbd", "", caps).textContent = t.space;
    make("span", "", e).textContent = t[`move_${what}` as const];
  }
  const card = make("div", "mini-game-result", layer);
  const cardTop = make("span", "mini-game-above", card),
    cardBig = make("b", "", card),
    cardSub = make("span", "mini-game-below", card),
    facts = make("dl", "", card);
  const again = make("button", "mini-game-again", layer),
    againText = make("span", "", again);
  if (!TOUCH) make("em", "", again).textContent = t.space;

  /* ---- state ---- */
  let mode: Mode = "idle",
    open = true,
    ended = false,
    record = load(RECORD),
    sound = load(SOUND) === 1,
    picture = 0;
  const music = band();
  let play = rules(1, CALM, mine.known),
    bank = 0,
    lastAt = 0,
    clock = 0,
    warm = 1,
    overAt = 0,
    lock = 0,
    sky = heavens(1),
    drift = 0;
  /** What waits on the road in this round, what the robot wears, how long the moves are shown, and which were used already. */
  let treats: { d: number; kind: Gear }[] = [],
    wear: Gear | "" = "",
    helpTo = 0;
  const used = new Set<Move>();
  /** The trail of the paint: distance, place across the road and width; and what has just flown off the robot. */
  let trail: ([d: number, x: number, wide: number] | null)[] = [],
    lost: { kind: Gear; from: number; s: number } | null = null;
  /** 0 is the quiet page, 1 the whole world. In between the world unrolls from the robot to the horizon. */
  let grow = 0;
  const was = { d: 0, x: 0, y: 0 };
  const feel = {
    sus: 0,
    susV: 0,
    ant: 0,
    antV: 0,
    arm: 0,
    face: 1,
    wheel: 0,
    shake: 0,
    lean: 0,
    duck: 0,
    sit: 0,
    turn: 1,
    glance: 0,
    glanceAt: -9,
    flash: 0,
    coil: 0,
    jet: 0,
    volt: 0,
    open: 0,
    time: 0,
    ball: 0,
    honk: 0,
    roll: 0,
    until: 0,
  };
  let mood: Mood = "";
  const BACK = 6.2,
    cam = {
      w: 0,
      h: 0,
      d: 1,
      k: 80,
      f: 0,
      back: BACK,
      cx: 0,
      gy: 0,
      hz: 0,
      hy: 0,
      size: 0,
      water: 0,
      turn: 0,
      bulge: 0,
      top: 0,
      front: 0,
      low: 0,
      side: 0,
      foot: 0,
      hint: 0,
    };
  /** The moon, if it is up; and the places of all letters above the sky, the title first. */
  let moonAt: [x: number, y: number, r: number] | null = null,
    texts: Box[] = [];
  const title = (): Box => texts[0] ?? [0, 0, 0, 0];
  const view = { d: 0, x: 0, b: 0, db: 0, r: 0, dr: 0, y: 0 };
  let dust: Speck[] = [],
    notes: Note[] = [],
    tipNow = "",
    dim = 0,
    shade = 0,
    hinted = 0,
    hint = 0,
    level = 1;
  /** What the end of a round shows: the score counts up, and a record is celebrated once it has arrived. */
  const result = { score: 0, fresh: false, shown: 0, party: 0, shot: 0, solved: 0 };
  const old = document.createElement("canvas");
  let oldAlpha = 0,
    slow = 0,
    late = 0,
    font = "";
  let C = colours(false, sky),
    isDark = false;

  /** Not only for looks. The magic hat is none of HELPERS, because it comes in long rounds only, but it helps too. */
  const isHelper = (kind: Gear): kind is Helper => kind === "hat" || HELPERS.some((q) => q === kind);
  const show = (m: Mode) => {
    mode = m;
    if (m === "idle") delete root.dataset.miniGame;
    else root.dataset.miniGame = "run";
    layer.dataset.mode = m;
    if (m === "idle") delete root.dataset.miniGameSky;
    if (m !== "run") {
      sign(null);
      music.wind(0);
    }
    if (sound && m === "run") music.on();
    if (m === "idle" || m === "pause") music.off();
  };
  /** Keeps the picture of this moment; it fades out over the next ones, so nothing jumps. */
  const fade = () => {
    if (!cam.w) return;
    old.width = canvas.width;
    old.height = canvas.height;
    brush(old).drawImage(canvas, 0, 0);
    oldAlpha = 1;
  };
  function renew(speed: number) {
    const seed = (Math.random() * 4294967296) >>> 0,
      mixed = <T>(list: readonly T[], n: number) =>
        list
          .map((q, i): [number, T] => [hash(seed + i, n), q])
          .sort((a, b) => a[0] - b[0])
          .map((q) => q[1]);
    play = rules(seed, CALM, mine.known, mine.done, mine.far);
    play.r.v = speed;
    sky = heavens(seed, sky.first);
    /* Every third find is only for looks; everything else helps. Each one comes once before one comes again. */
    const aid = mixed(HELPERS, 71),
      looks = mixed<Gear>(["cap", "goggles", "propeller"], 72);
    treats = [
      { d: 1050, kind: "crown" },
      { d: lerp(1900, 2300, hash(seed, 76)), kind: "hat" },
    ];
    wear = "";
    trail = [];
    lost = null;
    for (let i = 0, n = 0, d = lerp(80, 125, hash(seed, 73)); i < 30; i++, d += lerp(130, 200, hash(seed + i, 75)))
      treats.push({ d, kind: (i % 3 === 1 && looks.pop()) || nth(aid, n++ % aid.length) });
    treats.sort((a, b) => a.d - b.d);
    helpTo = mine.known === ALL ? 11 : 22;
    used.clear();
    jobAt = 0;
    jobNowKind = "";
    star = guest = null;
    starAt = clock + 5;
    guestAt = clock + lerp(9, 15, hash(seed, 74));
    Object.assign(result, { party: 0, shot: 0, solved: 0 });
    Object.assign(was, { d: 0, x: 0, y: 0 });
    Object.assign(feel, {
      until: 0,
      sus: 0,
      susV: 0,
      sit: 0,
      duck: 0,
      lean: 0,
      shake: 0,
      glanceAt: -9,
      coil: 0,
      jet: 0,
      volt: 0,
      open: 0,
      time: 0,
      ball: 0,
      honk: 0,
    });
    mood = "";
    Object.assign(view, { x: 0, y: 0, dr: 0 });
    bank = 0;
    dust = [];
    notes = [];
    warm = level = 1;
  }
  function start() {
    fit();
    renew(0);
    if (CALM) grow = 1;
    show("run");
    if (CALM) {
      measure();
      settle(1);
    }
    layer.focus({ preventScroll: true });
    music.play("go");
    say.textContent = TOUCH ? t.introTouch : t.intro;
    picture = requestAnimationFrame(frame);
  }
  function retry() {
    if (ended) return gone();
    fade();
    renew(5);
    feel.face = 0;
    show("run");
    layer.focus({ preventScroll: true });
    music.play("go");
    say.textContent = t.running;
  }
  /** Escape or the small button: the world rolls back to the robot, then the game is gone. */
  function leave() {
    if (mode === "idle") return;
    if (ended || CALM) return gone();
    show("idle");
  }
  function gone() {
    stop();
    if (ended) o.onFinish();
    else o.onLeave();
  }
  function stop() {
    if (!open) return;
    open = false;
    cancelAnimationFrame(picture);
    ends.abort();
    sizes.disconnect();
    music.close();
    delete root.dataset.miniGame;
    delete root.dataset.miniGameSky;
    layer.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((q) => q !== sheet);
  }
  function pause() {
    play.up();
    fingers.clear();
    release();
    if (mode !== "run") return;
    show("pause");
    fill(t.pause, "", t.resume);
    digits(Math.round(play.score));
    say.textContent = t.pause + ". " + t.resume;
  }
  function resume() {
    show("run");
    warm = 0;
    layer.focus({ preventScroll: true });
  }
  const fill = (top: string, sub: string, button: string) => {
    cardTop.textContent = top;
    cardSub.textContent = sub;
    againText.textContent = button;
    cardSub.hidden = !sub;
    facts.hidden = mode !== "over";
  };
  /** The big number. Every place is as wide as its last digit, so nothing moves while it counts up. */
  let places: HTMLElement[] = [];
  function digits(goal: number) {
    places = [...number(goal)].map((c) => {
      const e = document.createElement("span");
      e.textContent = c;
      return e;
    });
    cardBig.replaceChildren(...places);
    const em = parseFloat(getComputedStyle(cardBig).fontSize),
      wide = places.map((e) => (e.textContent === "\u202f" ? 0.13 : e.getBoundingClientRect().width / em));
    places.forEach((e, i) => {
      e.style.width = nth(wide, i).toFixed(4) + "em";
    });
  }
  function count(now: number) {
    const text = [...number(now)],
      empty = places.length - text.length;
    places.forEach((e, i) => {
      put(e, text[i - empty] || "0");
      e.style.visibility = i < empty ? "hidden" : "";
    });
  }
  function fallen() {
    overAt = clock;
    view.d = play.r.d;
    notes = [];
    guest = null;
    lock = performance.now() + 420; // real time: a press that was meant as a jump must not skip the result
    const score = Math.round(play.score),
      before = record,
      fresh = score > record;
    if (fresh) {
      record = score;
      store(RECORD, record);
    }
    if (play.r.d > mine.far) {
      mine.far = Math.floor(play.r.d);
      save();
    }
    Object.assign(result, { score, fresh, shown: CALM ? score : 0, party: 0 });
    show("over");
    layer.classList.toggle("mini-game-record", fresh);
    layer.classList.toggle("mini-game-counted", CALM);
    const left = t.togo.replace("#", number(before - score + 1)),
      { solved } = result;
    fill(ended ? t.ended : t.over, fresh ? t.fresh : left, ended ? t.cont : t.again);
    digits(score);
    count(result.shown);
    const list: [name: string, value: string, fine?: boolean][] = [
      [t.distance, number(play.r.d) + "\u202fm"],
      [t.lamps, number(play.count.lamps)],
      [t.streak, number(play.best)],
    ];
    if (solved) list.splice(1, 0, [solved > 1 ? t.solved : t.solvedOne, String(solved), true]);
    facts.replaceChildren(
      ...list.map(([name, value, fine]) => {
        const e = document.createElement("div");
        e.className = fine ? "mini-game-new" : "";
        make("dt", "", e).textContent = name;
        make("dd", "", e).textContent = value;
        return e;
      }),
    );
    say.textContent = `${t.over}: ${score} ${t.points}. ${fresh ? t.fresh : left}. ${list.map(([name, value]) => name + " " + value).join(", ")}. ${ended ? t.cont : t.again}`;
  }
  function tally() {
    const { score, fresh, shown } = result,
      k = CALM ? 1 : clamp((clock - overAt - 0.4) / 0.75, 0, 1),
      now = Math.round(score * (1 - (1 - k) ** 3));
    if (now !== shown) {
      if (Math.floor((now / score) * 12) !== Math.floor((shown / score) * 12)) music.play("tick", now / score);
      result.shown = now;
      count(now);
    }
    if (k < 1 || result.party) return;
    result.party = clock;
    layer.classList.add("mini-game-counted");
    if (fresh) {
      music.play("record");
      cheer(90);
    }
  }

  /* ---- the small task and the moves at a glance ---- */
  let jobNowKind = "",
    jobAt = 0,
    jobSince = 0;
  /** Shows the task; on a small screen the words go after a few seconds, the sign and the number stay. */
  function tasks() {
    const q = play.task;
    if (mode !== "run" || clock < jobAt) return;
    const now = q ? q.kind + q.goal : "";
    if (now !== jobNowKind) {
      jobNowKind = now;
      job.classList.remove("mini-game-done");
      job.classList.toggle("mini-game-empty", !q);
      if (q) {
        jobSign.replaceChildren(drawn(q.kind));
        jobText.textContent = toDo(q.kind, q.goal);
        jobSince = play.r.t;
        jobBar.style.setProperty("--mini-game-parts", String(Math.min(q.goal, 10)));
        put(jobNow, ofAll(q.goal, q.goal)); // measured with the longest number it will show
      }
      measure();
    }
    if (!q) return;
    marks(q.now / q.goal);
    put(jobNow, ofAll(q.now, q.goal));
    job.classList.toggle("mini-game-short", play.r.t - jobSince > 6);
  }
  const ofAll = (now: number, goal: number) => `${number(now)}\u202f/\u202f${number(goal)}`;
  /** One mark after the other gets its paint. */
  function marks(k: number) {
    const clip = `inset(0 ${(100 - 100 * k).toFixed(1)}% 0 0)`;
    if (jobFill.style.clipPath !== clip) jobFill.style.clipPath = clip;
  }
  const toDo = (kind: TaskKind, goal: number) =>
    (kind === "boost" && goal === 1 ? t.task_boost1 : t[`task_${kind}` as const]).replace("#", number(goal));
  function solved(what: TaskKind, goal: number) {
    jobAt = clock + 2.6;
    jobNowKind = "";
    job.classList.add("mini-game-done");
    job.classList.remove("mini-game-short", "mini-game-empty");
    jobSign.replaceChildren(drawn("done"));
    jobText.textContent = t.taskDone;
    jobNow.textContent = "";
    marks(1);
    say.textContent = t.taskDone + " " + toDo(what, goal);
  }
  /** A move leaves as soon as it was made. In a lesson, and while a gift is on, there is no room for them. */
  function hints() {
    const on = mode === "run" && play.r.t < helpTo && !play.r.boost && !play.lesson?.show;
    help.classList.toggle("mini-game-shown", on);
    if (on) {
      /* Each move stands in its own lane and stays there when the robot changes to another one, as far as there is room. */
      const [px, , k] = at(view.d - 1.1, 0, 0),
        wide = Math.min(Math.max(LANE * k, 104), (cam.w - 12) / 3),
        room = Math.max(0, cam.w / 2 - 6 - 1.5 * wide);
      help.style.translate = clamp(px - cam.w / 2, -room, room).toFixed(1) + "px 0";
      help.style.setProperty("--mini-game-lane", wide.toFixed(1) + "px");
    }
    for (const [what, e] of ways) e.classList.toggle("mini-game-made", used.has(what));
    hinted = on && ways.some(([what]) => !used.has(what)) ? 1 : 0;
  }
  function explain() {
    if (mode !== "run") return;
    helpTo = play.r.t + 9;
    used.clear();
    say.textContent = TOUCH ? t.introTouch : t.intro;
  }

  /* ---- sound: off until somebody wants it ---- */
  function voice(on: boolean) {
    sound = on;
    soundB.replaceChildren(drawn(on ? "loud" : "quiet"));
    soundB.setAttribute("aria-label", t.sound);
    soundB.setAttribute("aria-pressed", String(on));
    soundB.title = (on ? t.soundOff : t.soundOn) + (TOUCH ? "" : " (M)");
  }
  function switchSound() {
    voice(!sound);
    store(SOUND, sound ? 1 : 0);
    if (!sound) return music.off();
    music.on();
    music.play("right");
    if (mode === "pause")
      setTimeout(() => {
        if (mode === "pause") music.off();
      }, 500);
  }
  voice(sound);

  /* ---- input: four keys, one finger ---- */
  /** One move. In a lesson only the keys on the sign help; every other one shakes it. */
  function act(what: Exclude<Press, "up">) {
    if (!play.press(what)) {
      music.play("wrong");
      if (!CALM)
        tip.animate(
          [0, -9, 8, -5, 3, 0].map((q) => ({ transform: `translateX(${q}px)` })),
          260,
        );
      return;
    }
    used.add(what === "left" || what === "right" ? "side" : what);
    if (what === "left" || what === "right") music.play("side", what === "left" ? -1 : 1);
    if (what === "duck") music.play("duck");
  }
  const caps = new Map<Press, HTMLElement>();
  const release = () => {
    for (const c of caps.values()) c.classList.remove("mini-game-pressed");
  };
  const KEYS = new Map<string, Press>(
    Object.entries({
      " ": "jump",
      ArrowUp: "jump",
      w: "jump",
      ArrowDown: "duck",
      s: "duck",
      ArrowLeft: "left",
      a: "left",
      ArrowRight: "right",
      d: "right",
    } as const),
  );
  const keyOf = (e: KeyboardEvent) => (e.key.length === 1 ? e.key.toLowerCase() : e.key);
  /**
   * Somebody types in a field of the page, or a window such as the search of the Cloud is open. Every key belongs there
   * then, and the round waits. The game itself has neither.
   */
  const WINDOWS = `dialog[open], [aria-modal="true"], :is([popover=""], [popover="auto"]):popover-open`;
  const busyElsewhere = () => {
    const at = document.activeElement;
    if (at instanceof HTMLElement && (at.isContentEditable || at.matches("input, textarea, select"))) return "field";
    return [...document.querySelectorAll(WINDOWS)].some((q) => q.checkVisibility()) ? "window" : "";
  };
  /** What the last picture has seen of it: the key that closes a window still belongs to that window. */
  let elsewhere = busyElsewhere();
  function makeWay() {
    const before = elsewhere;
    elsewhere = busyElsewhere();
    if (elsewhere && mode === "run") pause();
    /* The window is gone: Space goes on with the round instead of opening the window again. */
    if (before === "window" && !elsewhere && mode !== "idle") layer.focus({ preventScroll: true });
  }
  /** Space, Enter or a tap: starts, continues and starts again. */
  function go() {
    if (mode === "pause") resume();
    else if (mode === "over" && performance.now() > lock) retry();
  }
  window.addEventListener(
    "keydown",
    (e) => {
      if (mode === "idle" || elsewhere || busyElsewhere()) return;
      const at = document.activeElement,
        free = !at || at === document.body || at === layer,
        key = keyOf(e),
        what = KEYS.get(key);
      if (e.key === "Escape") {
        e.preventDefault();
        return leave();
      }
      if ((free || layer.contains(at)) && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (key === "m") return switchSound();
        if (key === "h" || key === "?") return explain();
      }
      if (!free || e.ctrlKey || e.metaKey || e.altKey) return;
      if (mode === "run" ? !what : key !== " " && key !== "Enter") return;
      e.preventDefault();
      if (e.repeat) return;
      if (mode !== "run") return go();
      if (!what) return;
      caps.get(what)?.classList.add("mini-game-pressed");
      act(what);
    },
    { signal },
  );
  window.addEventListener(
    "keyup",
    (e) => {
      const what = KEYS.get(keyOf(e));
      if (what) caps.get(what)?.classList.remove("mini-game-pressed");
      if (what === "duck") play.up();
    },
    { signal },
  );
  /**
   * A finger acts as soon as its way is clear. One stroke acts once; one that turns into another direction acts again.
   * Every finger counts on its own. A mouse button jumps at once.
   */
  const REACH = 22,
    fingers = new Map<number, { x: number; y: number; done: Press | "" }>();
  canvas.addEventListener("pointerdown", (e) => {
    if (mode === "idle" || e.button) return;
    e.preventDefault();
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    if (mode !== "run") return go();
    if (e.pointerType === "mouse") return act("jump");
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, done: "" });
  });
  canvas.addEventListener("pointermove", (e) => {
    const finger = fingers.get(e.pointerId);
    if (!finger || mode !== "run") return;
    const dx = e.clientX - finger.x,
      dy = e.clientY - finger.y,
      wide = Math.abs(dx) > Math.abs(dy);
    if (Math.max(Math.abs(dx), Math.abs(dy)) < REACH) return;
    const way = wide ? (dx > 0 ? "right" : "left") : dy > 0 ? "duck" : "jump";
    if (way !== finger.done) {
      act(way);
      if (way === "duck") play.up();
    }
    Object.assign(finger, { x: e.clientX, y: e.clientY, done: way });
  });
  for (const name of ["pointerup", "pointercancel"] as const)
    canvas.addEventListener(name, (e) => {
      const finger = fingers.get(e.pointerId);
      fingers.delete(e.pointerId);
      if (name === "pointerup" && finger && !finger.done && mode === "run") act("jump");
    });
  canvas.addEventListener("contextmenu", (e) => {
    if (mode !== "idle") e.preventDefault();
  });
  exitB.addEventListener("click", leave);
  helpB.addEventListener("click", () => {
    explain();
    layer.focus({ preventScroll: true });
  });
  /* After a click with the mouse the keys belong to the game again. */
  soundB.addEventListener("click", (e) => {
    switchSound();
    if (e.detail || mode === "run") layer.focus({ preventScroll: true });
  });
  again.addEventListener("click", () => (mode === "pause" ? resume() : retry()));
  window.addEventListener("blur", pause, { signal });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        pause();
        music.off();
      }
    },
    { signal },
  );

  /* ---- signs: only in a lesson ---- */
  function sign(l: Lesson | null) {
    const now = l?.show ? l.what + l.ways.join("") : "";
    if (now !== tipNow) {
      tipNow = now;
      layer.classList.toggle("mini-game-teaches", !!now);
      caps.clear();
      if (l && now) {
        const moves: Exclude<Press, "up">[] = l.what === "side" ? l.ways.map((s) => (s < 0 ? "left" : "right")) : [l.what];
        tip.replaceChildren();
        if (TOUCH) {
          const e = make("span", "mini-game-finger", tip);
          e.dataset.move = moves.at(-1);
          make("i", "", e);
          e.append(drawn("hand"));
        } else
          for (const m of moves) {
            const cap = make("kbd", "", tip);
            caps.set(m, cap);
            cap.dataset.move = m;
            cap.append(m === "jump" ? t.space : drawn(m));
          }
      }
    }
    if (!l || !now) return;
    const [px, py, k] = at(play.r.d, play.r.x, 0);
    tip.style.translate = `${px.toFixed(1)}px ${Math.min(py, cam.h - (cam.h > 480 ? 104 : 72)).toFixed(1)}px`;
    tip.style.setProperty("--mini-game-lane", (LANE * k).toFixed(1) + "px");
    tip.classList.toggle("mini-game-good", l.done);
  }

  /* ---- size and camera ---- */
  /** Where the letters stand in a round, the title first and the task last. No star twinkles between them. */
  function measure() {
    const b = layer.getBoundingClientRect(),
      a = o.anchor();
    texts = [...(a ? [a] : []), stand, exitB, helpB, job]
      .map((e) => e.getBoundingClientRect())
      .map((q): Box => [q.left - b.left - 10, q.top - b.top - 6, q.right - b.left + 10, q.bottom - b.top + 6]);
    cam.hint = help.getBoundingClientRect().top - b.top;
  }
  /** Room for the longest task, so that nothing in the sky has to give way when the next one comes. */
  const ROOM = 330;
  /** Sun and moon stay below the title and below the task beside them. `k`: how much of the way they go in this picture. */
  function settle(k: number) {
    const task = last(texts);
    cam.low = lerp(cam.low, title()[3], k);
    cam.side = lerp(cam.side, Math.max(task[2], task[0] + ROOM), k);
    cam.foot = lerp(cam.foot, task[3], k);
  }
  function fit() {
    cam.w = layer.clientWidth;
    cam.h = layer.clientHeight;
    cam.d = Math.min(nth([2, 1.5, 1.25], slow), devicePixelRatio || 1);
    font = getComputedStyle(layer).fontFamily;
    canvas.width = Math.round(cam.w * cam.d);
    canvas.height = Math.round(cam.h * cam.d);
    const { w, h } = cam,
      tall = h > w * 1.05;
    cam.k = clamp(Math.min(h * 0.128, w * 0.192), 32, 210);
    cam.cx = w / 2;
    cam.gy = h * (tall ? 0.775 : 0.82);
    cam.hz = h * (tall ? 0.365 : 0.36);
    cam.hy = (cam.gy - cam.hz) / cam.k;
    lens(0);
    cam.size = Math.min(cam.hz * 1.02, w * 0.92, 520);
    layer.style.setProperty("--mini-game-foot", Math.round(h - cam.gy) + "px");
    if (mode !== "idle") measure();
    oldAlpha = 0;
    draw(0);
  }
  /**
   * A fast robot is seen through a wider lens: it keeps its size, and the road rushes by. The ground bends down like a
   * very small planet, so everything comes up over an edge about 52 ahead.
   */
  function lens(fast: number) {
    cam.back = BACK - 1.9 * fast;
    cam.f = cam.k * cam.back;
    cam.bulge = cam.hy / (52 * 52 + 104 * cam.back);
  }
  const sizes = new ResizeObserver(fit);
  function look(dt: number, rd: number, rx: number, ry: number) {
    lens(CALM ? 0 : ease(clamp(Math.max(feel.jet, feel.volt * 0.45), 0, 1)));
    /* After a fall the camera steps back with the robot, so the key below never covers it. */
    view.d = mode === "over" ? lerp(view.d, rd - (play.r.hit === "gap" ? 0.9 : 0), toward(6, dt)) : rd;
    const d = view.d;
    view.x = dt ? lerp(view.x, rx * 0.55, toward(9, dt)) : rx * 0.55;
    view.y = lerp(view.y, Math.max(0, ry - 0.5) * 0.35, dt ? toward(10, dt) : 1);
    view.b = play.bend(d);
    view.db = (play.bend(d + 1) - play.bend(d - 1)) / 2;
    view.r = play.rise(d);
    view.dr = (play.rise(d + 7) - play.rise(d - 3)) / 10;
    /* Uphill and downhill the picture tilts a little; after a fall it comes to rest, so the robot sits right above the key. */
    level = lerp(level, mode === "over" ? 0 : 1, dt ? toward(5, dt) : mode === "over" ? 0 : 1);
    cam.water = cam.hz + view.dr * 0.6 * cam.f * level;
    cam.turn = -view.db * cam.f * (CALM ? 0.25 : 0.5);
  }
  /** A place in the world on the screen: x, y, pixels per robot height, distance from the robot. */
  function at(d: number, lat: number, y: number): Place {
    const z = Math.max(d - view.d, 0.55 - cam.back),
      k = cam.f / (z + cam.back);
    const up = play.rise(d) - view.r - view.dr * z * 0.6 - cam.bulge * z * z + y;
    return [cam.cx + (play.bend(d) - view.b - view.db * z + lat - view.x) * k, cam.water + (cam.hy + view.y - up) * k, k, z];
  }

  /* ---- drawing helpers ---- */
  const upright = (y0: number, y1: number, ...stops: [at: number, colour: string][]) => {
    const g = x.createLinearGradient(0, y0, 0, y1);
    stops.forEach(([at, colour]) => g.addColorStop(at, colour));
    return g;
  };
  const disc = (cx: number, cy: number, r: number, colour: Fill) => {
    x.fillStyle = colour;
    x.beginPath();
    x.arc(cx, cy, r, 0, TAU);
    x.fill();
  };
  const pen = (colour: string, width: number) => {
    x.strokeStyle = colour;
    x.lineWidth = width;
    x.lineCap = x.lineJoin = "round";
  };
  /** A light fades in many small steps, so no ring shows. */
  const SOFT: readonly [number, number][] = [
    [0, 1],
    [0.12, 0.84],
    [0.3, 0.45],
    [0.5, 0.2],
    [0.7, 0.07],
    [0.85, 0.018],
    [1, 0],
  ];
  const glow = (cx: number, cy: number, r: number, colour: Colour, a: number) => {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
    for (const [at, v] of SOFT) g.addColorStop(at, css(colour, a * v));
    x.fillStyle = g;
    x.fillRect(cx - r, cy - r, r * 2, r * 2);
  };

  /* ---- backdrop: sky, mountains, lake ---- */
  /** Single mountains side by side; the highest one counts. `sharp` 1 gives straight flanks, more gives steep tops. */
  const peaks = (u: number, n: number, wide: number, sharp: number) => {
    const c = Math.floor(u / wide);
    let top = 0;
    for (let i = c - 1; i <= c + 1; i++) {
      const d = Math.abs(u / wide - i - lerp(0.15, 0.85, hash(i, n))) / lerp(0.75, 1.15, hash(i, n + 1));
      if (d < 1) top = Math.max(top, lerp(0.45, 1, hash(i, n + 2)) * (1 - d) ** sharp);
    }
    return top;
  };
  const RIDGE = {
    far: (u: number) => 0.04 + 0.8 * peaks(u, 11, 0.4, 1.12) + 0.09 * noise(u * 11, 14) + 0.035 * noise(u * 34, 15),
    mid: (u: number) => 0.08 + 0.55 * peaks(u, 21, 0.27, 0.9) + 0.14 * noise(u * 5, 24) + 0.03 * noise(u * 30, 25),
    shore: (u: number) => 0.12 + 0.75 * Math.max(0, noise(u * 2.6, 31) - 0.3) + 0.12 * noise(u * 9, 32),
  };
  /** A ridge on the screen: `at(u)` for one place, `list` for all visible ones. Fixed places, so no edge flickers. */
  function ridge(name: keyof typeof RIDGE, speed: number, base: number, tallness: number): Ridge {
    const s = cam.size * 1.35 + 160,
      from = -(cam.cx + cam.turn) / s + (drift * speed) / 8,
      list: Peak[] = [];
    const at = (u: number): Peak => [(u - from) * s, base - RIDGE[name](u) * tallness, u];
    for (let i = Math.floor(from / 0.0075); ; i++) {
      const p = at(i * 0.0075);
      list.push(p);
      if (p[0] > cam.w) return { list, at, from, to: from + cam.w / s };
    }
  }
  const area = (list: readonly Peak[], base: number) => {
    x.beginPath();
    x.moveTo(nth(list, 0)[0], base);
    for (const p of list) x.lineTo(p[0], p[1]);
    x.lineTo(nth(list, list.length - 1)[0], base);
    x.closePath();
  };
  const FIR: readonly [number, number][] = [
    [0.17, 0.62],
    [0.1, 0.62],
    [0.25, 0.33],
    [0.15, 0.33],
    [0.33, 0],
  ];
  const fir = (cx: number, cy: number, s: number) => {
    x.moveTo(cx, cy - s);
    for (const [dx, dy] of FIR) x.lineTo(cx + dx * s, cy - dy * s);
    for (const [dx, dy] of [...FIR].reverse()) x.lineTo(cx - dx * s, cy - dy * s);
    x.closePath();
  };
  function woods({ at, from, to }: Ridge, n: number, size: number, dense: number) {
    x.beginPath();
    for (let i = Math.floor(from / 0.011) - 3; i < to / 0.011 + 3; i++) {
      const [px, py, u] = at((i + hash(i, n + 2) * 0.6) * 0.011),
        crowd = noise(u * 7, n);
      if (crowd > dense && hash(i, n) < (crowd - dense) * 3.4) fir(px, py + size * 0.12, size * lerp(0.45, 1.2, hash(i, n + 1)));
    }
    x.fill();
  }
  function clouds(water: number) {
    const { w, size } = cam,
      span = w + 420;
    for (let i = 0; i < 6; i++) {
      const s = size * lerp(0.08, 0.15, hash(i, 71)),
        px =
          ((((((i + hash(i, 72) * 0.7) / 6) * span + cam.turn * 0.7 - drift * 0.6 - (CALM ? 0 : clock * 2.4)) % span) + span) % span) - 210;
      /* Never behind the title, whose letters need a plain sky. */
      const py = Math.max(water - size * lerp(0.6, 0.86, hash(i, 73)), cam.low + s * lerp(1.2, 2.8, hash(i, 74)));
      /* Close to any other letters it dissolves: it drifts, and they stand still. */
      const thin = Math.min(
        1,
        ...texts.map((q) => clamp(Math.max(q[0] - px - s * 1.5, px - s * 1.5 - q[2], q[1] - py, py - s * 1.15 - q[3]) / 40, 0, 1)),
      );
      x.fillStyle = upright(py - s, py + s * 0.1, [0, css(C.cloud, lerp(0.9, 0.5, C.night) * thin)], [1, css(C.cloud, 0.06 * thin)]);
      x.beginPath();
      x.moveTo(px - s * 1.5, py);
      x.arc(px - s * 1.15, py - s * 0.36, s * 0.36, Math.PI / 2, Math.PI * 1.45);
      x.arc(px - s * 0.45, py - s * 0.62, s * 0.52, Math.PI * 1.1, Math.PI * 1.8);
      x.arc(px + s * 0.42, py - s * 0.55, s * 0.42, Math.PI * 1.35, Math.PI * 1.95);
      x.arc(px + s * 1.1, py - s * 0.3, s * 0.3, Math.PI * 1.5, Math.PI / 2);
      x.closePath();
      x.fill();
    }
  }
  function heaven(water: number, size: number) {
    const { w } = cam;
    x.fillStyle = upright(0, water, [0, css(C.top)], [0.55, css(C.high)], [1, css(C.low)]);
    x.fillRect(0, 0, w, water + 2);
    if (C.stars > 0.02)
      for (let i = 0; i < 90; i++) {
        const sx = hash(i, 61) * w,
          sy = 12 + hash(i, 62) ** 1.3 * (water - size * 0.3 - 12),
          a = C.stars * (1 - sy / water) * lerp(0.35, 1, hash(i, 63));
        if (texts.some((q) => sx > q[0] && sx < q[2] && sy > q[1] && sy < q[3])) continue;
        x.fillStyle = css(WHITE, a * (CALM ? 1 : 0.72 + 0.28 * Math.sin(clock * lerp(0.6, 2, hash(i, 64)) + i)));
        x.beginPath();
        x.arc(sx, sy, lerp(0.6, 1.5, hash(i, 65) ** 3), 0, TAU);
        x.fill();
      }
    aurora(water, size);
    clouds(water);
    /* The sun goes down in the evening, the moon takes over at night. */
    const dark = sky.share("night"),
      r = clamp(size * 0.07, 13, 30),
      moon = dark > 0.5,
      by = (n: SceneName) => SCENES[n].sun;
    const climb = moon
      ? lerp(-0.12, 0.58, ease(dark * 2 - 1))
      : dark
        ? lerp(by(sky.now === "night" ? sky.then : sky.now), -0.12, dark * 2)
        : lerp(by(sky.now), by(sky.then), ease(sky.k));
    const sx = w * (moon ? sky.moonAt : sky.sunAt) + cam.turn,
      high = water - size * climb;
    /* On a narrow screen it would stand behind the title or the task; there it stays just below. */
    const [a, , b] = title(),
      under = b ? clamp(Math.min(b + 30 - sx + r, sx + r + 30 - a) / 40, 0, 1) : 0,
      free = lerp(high, Math.max(high, cam.low + r + 4), under),
      beside = clamp((cam.side + 34 - sx + r) / 40, 0, 1),
      sy = lerp(free, Math.max(free, cam.foot + r + 4), beside);
    moonAt = moon ? [sx, sy, r] : null;
    glow(sx, sy, r * (moon ? 6 : 8), C.glow, moon ? 0.34 : isDark ? 0.36 : 0.8);
    disc(sx, sy, r, css(C.sun));
    if (moon) {
      x.save();
      x.clip();
      x.fillStyle = tone(C.high, C.sun, 0.72);
      for (const [mx, my, mr] of [
        [-0.35, -0.2, 0.26],
        [0.3, 0.32, 0.2],
        [0.28, -0.42, 0.13],
        [-0.15, 0.5, 0.12],
      ] as const) {
        x.beginPath();
        x.arc(sx + mx * r, sy + my * r, mr * r, 0, TAU);
        x.fill();
      }
      if (sky.thin) disc(sx - r * sky.thin, sy - r * 0.16, r * 0.98, tone(C.high, C.sun, 0.1)); // a crescent
      x.restore();
    }
    falling(water, size);
    return { sx, sr: r };
  }
  /** `up` lets the mountains grow, `drop` moves everything down: both only while the world comes and goes. */
  function backdrop(up: number, drop: number) {
    const { w, h } = cam,
      size = cam.size,
      water = cam.water + drop,
      haze = mix(C.low, C.high, 0.35);
    const { sx, sr } = heaven(water, size);
    visitor("sky", water, size);
    const far = ridge("far", 0.02, water, size * 0.6 * up);
    x.fillStyle = upright(water - size * 0.55, water, [0, css(C.far)], [1, tone(C.far, haze, 0.72)]);
    area(far.list, water);
    x.fill();
    x.fillStyle = upright(water - size * 0.56, water - size * 0.14, [0, css(C.snow, 0.98)], [1, css(C.snow, 0.5)]);
    x.beginPath();
    const depth = ([, y, u]: Peak) =>
      Math.max(0, (water - y) / size - 0.2) * size * lerp(0.3, 0.9, noise(u * 36, 16)) + (noise(u * 90, 17) - 0.5) * 5;
    for (const p of far.list) x.lineTo(p[0], p[1]);
    for (const p of [...far.list].reverse()) x.lineTo(p[0], p[1] + Math.max(0, depth(p)));
    x.closePath();
    x.fill();
    const mid = ridge("mid", 0.045, water, size * 0.34 * up);
    x.fillStyle = upright(water - size * 0.26, water, [0, css(C.mid)], [1, tone(C.mid, haze, 0.62)]);
    area(mid.list, water);
    x.fill();

    const bed = water + Math.max(size * 0.42, 120);
    x.fillStyle = upright(water, bed, [0, css(C.lake)], [1, css(C.deep)]);
    x.fillRect(0, water, w, h - water);
    x.save();
    x.beginPath();
    x.rect(0, water, w, bed - water);
    x.clip();
    const wave = CALM ? 0 : clock;
    for (const [{ list }, colour, flat, a] of [
      [far, C.far, 0.4, 0.5],
      [mid, C.mid, 0.46, 0.6],
    ] as const) {
      x.fillStyle = upright(water, water + size * 0.24, [0, css(colour, a)], [1, css(colour, 0.05)]);
      area(
        list.map(([px, py, u]): Peak => [px, water + (water - py) * flat, u]),
        water,
      );
      x.fill();
    }
    for (let i = 0; i < 26; i++) {
      const k = i / 26,
        gy = water + 3 + k * k * size * 0.3,
        wide = sr * lerp(0.8, 2.3, k) * (0.55 + 0.45 * Math.sin(wave * lerp(0.7, 1.7, hash(i, 81)) + i * 2.1));
      x.fillStyle = css(C.sun, 0.62 * (1 - k * 0.7));
      x.beginPath();
      x.roundRect(sx - wide + (hash(i, 82) - 0.5) * sr * 1.6, gy, wide * 2, lerp(1, 2.2, k), 1);
      x.fill();
    }
    x.fillStyle = css(WHITE, lerp(0.34, 0.08, C.night));
    for (let i = 0; i < 16; i++) {
      const len = lerp(24, 96, hash(i, 84)),
        span = w + 200,
        px = ((((hash(i, 83) * span + cam.turn - wave * 3) % span) + span) % span) - 100;
      x.fillRect(px, water + 5 + hash(i, 85) * size * 0.24, len, 1);
    }
    x.restore();
    const shore = ridge("shore", 0.07, water + 2, size * 0.1);
    x.fillStyle = tone(C.shore, haze, 0.18);
    area(shore.list, water + 2);
    x.fill();
    visitor("shore", water, size);
    x.fillStyle = tone(C.shore, haze, 0.18);
    woods(shore, 33, size * 0.06 * up, 0.55);
    x.fillStyle = css(WHITE, lerp(0.5, 0.12, C.night));
    x.fillRect(0, water + 1, w, 1);
    mist(water, size);
    visitor("front", water, size);
  }

  /* ---- ground and road ---- */
  const fog = (z: number) => 1 - Math.exp(-Math.max(0, z) / 30);
  const turf = (z: number) => {
    const soil = tint(view.d + z, C.ground);
    return z < 0 ? mix(soil, C.earth, clamp(-z / cam.back, 0, 1) * 0.5) : mix(soil, C.hill, fog(z) * (1 - 0.5 * land(view.d + z, 3)));
  };
  /** The road is lighter than the meadow. Through the snow it runs cleared and a little darker. */
  const paved = (z: number) => {
    const bare = mix(mix(C.ground, C.hill, fog(z)), mix(mix(WHITE, C.glow, 0.16), [156, 172, 232], C.night), lerp(0.64, 0.25, C.night)),
      snow = land(view.d + z, 3);
    return snow ? mix(bare, C.deep, snow * 0.42) : bare;
  };
  /** The ground as stretches between two edges, nearest first. Drawn from the far end, each covers what lies behind it. */
  function stretches() {
    const n = 64,
      runs: Spot[][] = [];
    let run: Spot[] | null = null,
      prev: Spot | null = null;
    for (let i = 0; i <= n; i++) {
      const d = view.d + 1.1 - cam.back + (FAR + cam.back) * (i / n) ** 1.9,
        p: Spot = [...at(d, 0, 0), d];
      if (grow < 1 && p[1] < cam.front) break;
      if (prev && p[1] < prev[1]) {
        if (!run) {
          run = [prev];
          runs.push(run);
        }
        run.push(p);
      } else run = null;
      prev = p;
    }
    return runs;
  }
  const last = <T>(list: readonly T[]) => nth(list, list.length - 1);
  /** A fill that follows the distance: the colour of every place of a stretch at its height on the screen. */
  function distance(run: readonly Spot[], colour: (z: number) => Colour) {
    const low = Math.max(
        0,
        run.findLastIndex((p) => p[1] > cam.h + 60),
      ),
      top = last(run)[1],
      size = Math.max(1, nth(run, low)[1] - top);
    const g = x.createLinearGradient(0, top, 0, top + size),
      step = Math.max(1, Math.floor((run.length - low) / 9));
    for (let i = run.length - 1; i >= low; i -= step) {
      const p = nth(run, i);
      g.addColorStop(clamp((p[1] - top) / size, 0, 1), css(colour(p[3])));
    }
    g.addColorStop(1, css(colour(nth(run, low)[3])));
    return g;
  }
  const strip = (run: readonly Spot[], a: number, b: number) => {
    x.beginPath();
    for (const p of run) x.lineTo(p[0] + a * p[2], p[1]);
    for (const p of [...run].reverse()) x.lineTo(p[0] + b * p[2], p[1]);
    x.closePath();
  };
  const slab = (a: number, b: number, from: number, to: number) => {
    const p = at(a, 0, 0),
      q = at(b, 0, 0);
    if (q[1] >= p[1] || p[1] < 0) return;
    x.moveTo(p[0] + from * p[2], p[1]);
    x.lineTo(q[0] + from * q[2], q[1]);
    x.lineTo(q[0] + to * q[2], q[1]);
    x.lineTo(p[0] + to * p[2], p[1]);
    x.closePath();
  };
  function ground(run: readonly Spot[]) {
    const { w, h } = cam,
      top = last(run),
      from = nth(run, 0)[4],
      to = top[4];
    x.fillStyle = distance(run, turf);
    x.beginPath();
    x.moveTo(0, h + 2);
    for (let sx = 0; sx <= w + 23; sx += 24) {
      const lat = (sx - top[0]) / top[2],
        wide = ease(clamp((Math.abs(lat) - ROAD) / 7, 0, 1));
      x.lineTo(sx, top[1] - top[2] * wide * (noise(lat / 7 + 40, 44) * 0.7 + noise(lat / 2.6, 45) * 0.16));
    }
    x.lineTo(w, h + 2);
    x.fill();
    x.fillStyle = css(mix(C.ground, WHITE, 0.6), lerp(0.09, 0.05, C.night));
    for (let i = Math.floor(from / 9); i * 9 < to; i++) {
      const a = at(Math.max(from, i * 9), 0, 0)[1],
        b = at(Math.min(to, i * 9 + 4.5), 0, 0)[1];
      if (b < a) x.fillRect(0, b, w, a - b);
    }
    pen(tone(C.ground, WHITE, lerp(0.36, 0.16, C.night)), 1.5);
    x.beginPath();
    for (let i = Math.ceil(from / 0.8); i * 0.8 < Math.min(to, view.d + 30); i++)
      for (const s of [-1, 1]) {
        if (hash(i, 95 + s) < 0.55) continue;
        const [px, py, k] = at(i * 0.8, s * (ROAD + 0.4 + 6 * hash(i, 97 + s) ** 1.4), 0),
          q = k * lerp(0.07, 0.15, hash(i, 93 + s));
        if (px < -20 || px > w + 20 || py > h + 20) continue;
        for (const l of [-0.7, 0, 0.7]) {
          x.moveTo(px + l * q * 0.5, py);
          x.lineTo(px + l * q, py - q);
        }
      }
    x.stroke();
  }
  function road(run: readonly Spot[]) {
    const from = nth(run, 0)[4],
      to = last(run)[4],
      edge = mix(WHITE, C.glow, 0.1),
      light = lerp(0.85, 0.4, C.night);
    x.fillStyle = css(C.earth, 0.2);
    strip(run, -ROAD - 0.13, ROAD + 0.13);
    x.fill();
    x.fillStyle = distance(run, paved);
    strip(run, -ROAD, ROAD);
    x.fill();
    x.fillStyle = css(edge, light);
    x.beginPath();
    for (let i = Math.floor(from / 3.2); i * 3.2 < to; i++)
      for (const s of [-0.5, 0.5]) slab(Math.max(from, i * 3.2 + 0.8), Math.min(to, i * 3.2 + 2.4), s * LANE - 0.035, s * LANE + 0.035);
    x.fill();
    for (const s of [-1, 1]) {
      strip(run, s * (ROAD - 0.17), s * (ROAD - 0.08));
      x.fill();
    }
    /* While the hints are on, the marks below them fade and the road steps back from the letters: no line runs through a word. */
    if (hint > 0.01 && nth(run, 0)[1] > cam.hint - 22) {
      const g = x.createLinearGradient(0, cam.hint - 22, 0, cam.hint + 18),
        c = mix(paved(0), layer.dataset.road === "dark" ? INK : WHITE, 0.3);
      g.addColorStop(0, css(c, 0));
      g.addColorStop(1, css(c, 0.94 * hint));
      x.fillStyle = g;
      strip(run, -ROAD + 0.17, ROAD - 0.17);
      x.fill();
    }
    for (const g of play.gaps) if (g.b > from && g.a < to) hole(g);
  }
  /** The gap in the next lane, if both make one hole. */
  const joined = (g: Gap, s: number) => play.gaps.find((q) => q.a === g.a && q.lane === g.lane + s);
  /** A hole with walls, so that it reads as deep: only the walls that face us show. */
  function hole(g: Gap) {
    if (joined(g, -1)) return;
    let end = g;
    for (let more = joined(g, 1); more; more = joined(more, 1)) end = more;
    const l = g.lane === 0 ? -ROAD : g.x - LANE / 2,
      r = end.lane === 2 ? ROAD : end.x + LANE / 2,
      deep = -1.5;
    const near = at(g.a, l, 0),
      nearR = at(g.a, r, 0),
      far = at(g.b, l, 0),
      farR = at(g.b, r, 0);
    if (far[1] >= near[1]) return;
    const wall = (p: Place, q: Place) => {
      x.beginPath();
      x.moveTo(p[0], p[1]);
      x.lineTo(q[0], q[1]);
      x.lineTo(q[0], q[1] - deep * q[2]);
      x.lineTo(p[0], p[1] - deep * p[2]);
      x.closePath();
      x.fill();
    };
    x.save();
    x.beginPath();
    x.moveTo(near[0], near[1]);
    x.lineTo(far[0], far[1]);
    x.lineTo(farR[0], farR[1]);
    x.lineTo(nearR[0], nearR[1]);
    x.closePath();
    const dark = mix(C.earth, [6, 14, 34], 0.55);
    x.fillStyle = css(dark);
    x.fill();
    x.clip();
    const k = far[2];
    x.fillStyle = upright(far[1], far[1] + 1.3 * k, [0, tone(C.earth, C.ground, 0.35)], [1, css(dark)]);
    wall(far, farR);
    x.fillStyle = tone(C.earth, dark, 0.45);
    wall(near, far);
    wall(farR, nearR);
    x.fillStyle = css(paved(far[3]), 0.9);
    x.fillRect(far[0], far[1], farR[0] - far[0], Math.max(1, 0.09 * k));
    x.restore();
    for (let q: Gap | undefined = g; q; q = joined(q, 1)) if (q.full) filling(q);
  }
  /** What a snowball or the magic hat left in a gap: packed snow, or a pond. */
  function filling(g: Gap) {
    const snow = g.full === "snow",
      l = g.lane === 0 ? -ROAD : g.x - LANE / 2,
      r = g.lane === 2 ? ROAD : g.x + LANE / 2;
    const near = at(g.a - 0.05, l, 0),
      nearR = at(g.a - 0.05, r, 0),
      far = at(g.b + 0.05, l, 0),
      farR = at(g.b + 0.05, r, 0),
      mid = at(g.d, g.x, 0);
    /* Side by side they are one pond: only the outer shores are round. */
    const shore = (s: number) => (joined(g, s)?.full === g.full ? 0.02 : -0.12) * s * mid[2];
    x.globalAlpha = ease(clamp((play.r.t - g.gone) * 7, 0, 1));
    x.fillStyle = snow ? css(frost()) : tone(lit([64, 158, 226]), C.glow, 0.12);
    x.beginPath();
    x.moveTo(near[0], near[1]);
    x.quadraticCurveTo(lerp(near[0], far[0], 0.5) + shore(-1), mid[1], far[0], far[1]);
    x.lineTo(farR[0], farR[1]);
    x.quadraticCurveTo(lerp(nearR[0], farR[0], 0.5) + shore(1), mid[1], nearR[0], nearR[1]);
    x.quadraticCurveTo(mid[0], near[1] + (snow ? 0.1 : -0.04) * near[2], near[0], near[1]);
    x.fill();
    pen(snow ? tone(C.earth, frost(), 0.72) : css(WHITE, 0.6), Math.max(1, 0.035 * mid[2]));
    x.beginPath();
    for (const [q, u] of [
      [-0.3, 0.3],
      [0.22, 0.55],
      [-0.1, 0.8],
    ] as const) {
      const p = at(lerp(g.a, g.b, u), g.x + q * LANE, 0);
      x.moveTo(p[0] - 0.2 * p[2], p[1]);
      x.quadraticCurveTo(p[0], p[1] - 0.05 * p[2], p[0] + 0.2 * p[2], p[1]);
    }
    x.stroke();
    x.globalAlpha = 1;
  }

  /* ---- things beside the road ---- */
  /** How far a thing has come up while the world unrolls. */
  const popped = (sy: number) => (grow >= 1 ? 1 : spring(clamp((sy - cam.front) / (cam.h * 0.13), 0, 1)));
  const BESIDE = 8;
  /** A soft hill beside the road. It ends in the colour of the ground, so only its top stands out. */
  function hill(i: number, s: number) {
    const d = i * BESIDE + 2,
      [sx, sy, k, z] = at(d, 0, 0),
      n = 111 + s;
    const a = lerp(3.4, 7, hash(i, n)),
      tall = lerp(0.5, 2.7, hash(i, n + 2) ** 1.4) * popped(sy),
      wide = lerp(4, 9, hash(i, n + 4));
    const top = (lat: number) =>
      tall * ease(clamp((lat - a) / wide, 0, 1)) + 0.5 * tall * (noise(lat / 5 + i * 7, n + 6) - 0.3) * clamp((lat - a) / 6, 0, 1);
    if (tall < 0.02) return;
    const from = sx + s * a * k,
      end = s < 0 ? -30 : cam.w + 30;
    if ((end - from) * s > 0) {
      const step = clamp(k * 0.35, 9, 40),
        high = sy - tall * 1.3 * k;
      x.fillStyle = upright(high, sy, [0, tone(turf(z), z < 8 ? C.earth : C.ground, 0.24)], [1, css(turf(z))]);
      x.beginPath();
      x.moveTo(from, sy + 1);
      for (let px = from; (end - px) * s > 0; px += s * step) x.lineTo(px, sy - top(((px - sx) * s) / k) * k);
      x.lineTo(end, sy - top(((end - sx) * s) / k) * k);
      x.lineTo(end, sy + 1);
      x.fill();
    }
    if (noise(i / 3.3, n + 8) > 0.34)
      for (let j = 0; j < 7; j++) {
        const lat = a + 0.9 + hash(i * 7 + j, n + 10) * 15,
          px = sx + s * lat * k;
        if (hash(i * 7 + j, n + 12) < 0.3 || px < -90 || px > cam.w + 90) continue;
        tree(px, sy - top(lat) * k + 0.1 * k, k * lerp(1.5, 3, hash(i * 7 + j, n + 14)) * popped(sy), z, d, i * 7 + j);
      }
  }
  /** One tree, as the land has them. A fir: its shape, and the side towards the sun a little lighter. */
  function tree(px: number, py: number, s: number, z: number, d: number, i: number) {
    if (land(d, 1) > hash(i, 151)) return broad(px, py, s, z, i);
    const base = mix(mix(C.ground, C.earth, 0.72), C.hill, fog(z) * 0.72);
    x.fillStyle = css(mix(base, C.earth, 0.5));
    x.fillRect(px - s * 0.035, py - s * 0.06, s * 0.07, s * 0.12);
    x.fillStyle = css(base);
    x.beginPath();
    fir(px, py, s);
    x.fill();
    if (s < 14) return;
    x.fillStyle = css(mix(base, mix(C.hill, C.glow, 0.25), lerp(0.22, 0.14, C.night)));
    x.beginPath();
    x.moveTo(px, py - s);
    for (const [dx, dy] of FIR) x.lineTo(px + dx * s, py - dy * s);
    x.lineTo(px + 0.07 * s, py);
    x.lineTo(px + 0.1 * s, py - 0.33 * s);
    x.lineTo(px + 0.03 * s, py - 0.36 * s);
    x.lineTo(px + 0.05 * s, py - 0.62 * s);
    x.lineTo(px, py - 0.66 * s);
    x.fill();
    const snow = land(d, 3);
    if (!snow) return;
    x.fillStyle = tone(frost(), C.hill, fog(z) * 0.5, snow);
    x.beginPath();
    for (const [wide, y, tall] of [
      [0.33, 0, 0.16],
      [0.25, 0.33, 0.15],
      [0.17, 0.62, 0.38],
    ] as const) {
      x.moveTo(px - wide * s, py - y * s);
      for (let j = 0; j <= 4; j++)
        x.lineTo(px + (j / 2 - 1) * wide * 0.86 * s, py - (y + tall * (j % 2 ? 0.3 : 0.52) + (j === 2 ? tall * 0.12 : 0)) * s);
      x.lineTo(px + wide * s, py - y * s);
      x.lineTo(px + wide * 0.35 * s, py - (y + tall) * s);
      x.lineTo(px, py - (y + tall * (y > 0.5 ? 1 : 1.25)) * s);
      x.lineTo(px - wide * 0.35 * s, py - (y + tall) * s);
      x.closePath();
    }
    x.fill();
  }
  function post(d: number, s: number) {
    const [px, py, k, z] = at(d, s * (ROAD + 0.42), 0),
      tall = 0.62 * k * popped(py),
      w = 0.13 * k;
    if (z > 62) return;
    x.fillStyle = tone(mix(WHITE, [120, 134, 186], C.night), turf(z), fog(z) * 0.55);
    x.beginPath();
    x.roundRect(px - w / 2, py - tall, w, tall, [w * 0.45, w * 0.45, 0, 0]);
    x.fill();
    x.fillStyle = css(mix(ORANGE, [255, 140, 50], C.night));
    x.fillRect(px - w / 2, py - tall * 0.8, w, tall * 0.22);
    if (C.night > 0.4 && z < 40) glow(px, py - tall * 0.7, k * 0.34, [255, 130, 40], 0.4 * C.night);
  }
  /* ---- lands: behind every gate the road runs through another one ---- */
  const NAMED = [t.land_0, t.land_1, t.land_2, t.land_3, t.land_4],
    LANDS = NAMED.length;
  /** How much a place on the road belongs to a land, 0…1: 0 meadow, 1 autumn wood, 2 wind park, 3 snow, 4 village. */
  function land(d: number, which: number) {
    const at = d / MILE,
      i = Math.floor(at),
      k = ease(clamp(((at - i) * MILE) / 24, 0, 1));
    return (i > 0 && i % LANDS === which ? k : 0) + (i > 0 && (i - 1) % LANDS === which ? 1 - k : 0) + (i <= 0 && !which ? 1 : 0);
  }
  /** A colour of daylight as it looks now. */
  const lit = (c: Colour, k = 0.78) => (C.night ? mix(c, mix(C.earth, c, 0.16), C.night * k) : c);
  const frost = () => mix(WHITE, [92, 108, 160], C.night * 0.85);
  const SOIL: readonly [Colour, number][] = [
    [WHITE, 0],
    [[190, 158, 92], 0.3],
    [[168, 196, 120], 0.26],
    [[240, 246, 255], 0.86],
    [[132, 178, 140], 0.2],
  ];
  /** The ground of a place: every land has its own meadow. */
  function tint(d: number, base: Colour) {
    let c = base;
    for (let i = 1; i < LANDS; i++) {
      const a = land(d, i);
      if (a) {
        const [soil, much] = nth(SOIL, i);
        c = mix(c, i === 3 ? frost() : lit(soil), much * a);
      }
    }
    return c;
  }
  const LEAVES: readonly Colour[] = [
    [222, 128, 44],
    [236, 172, 62],
    [196, 88, 48],
    [164, 158, 76],
  ];
  function broad(px: number, py: number, s: number, z: number, i: number) {
    const far = fog(z) * 0.72,
      c = mix(lit(nth(LEAVES, Math.floor(hash(i, 152) * 4))), C.hill, far);
    x.fillStyle = tone(C.earth, C.hill, far);
    x.fillRect(px - s * 0.04, py - s * 0.4, s * 0.08, s * 0.44);
    x.fillStyle = css(c);
    x.beginPath();
    for (const [dx, dy, r] of [
      [-0.17, 0.46, 0.2],
      [0.17, 0.44, 0.21],
      [0, 0.68, 0.25],
    ] as const) {
      x.moveTo(px + (dx + r) * s, py - dy * s);
      x.arc(px + dx * s, py - dy * s, r * s, 0, TAU);
    }
    x.fill();
    if (s > 14) disc(px + 0.07 * s, py - 0.74 * s, 0.13 * s, tone(c, C.glow, 0.22));
  }
  /** What stands beside the road in one land only: wind turbines, snowmen, houses. */
  function landmark(i: number, s: number): Parameters<Add> | undefined {
    const d = i * 13 + 6 + hash(i, 160 + s) * 5,
      on = (n: number) => land(d, n) > 0.6;
    if (on(2) && hash(i, 162 + s) < 0.62) return [d, () => turbine(d, s * lerp(9, 19, hash(i, 164 + s)), i)];
    if (on(4) && hash(i, 162 + s) < 0.8) return [d, () => house(d, s * lerp(4.9, 7.6, hash(i, 164 + s)), i * 2 + s)];
    if (on(3) && hash(i, 162 + s) < 0.2) return [d, () => snowman(d, s * lerp(3.6, 4.6, hash(i, 164 + s)))];
  }
  function turbine(d: number, lat: number, i: number) {
    const [px, py, k, z] = at(d, lat, 0),
      far = fog(z) * 0.4,
      c = tone(mix([132, 148, 188], [134, 148, 200], C.night), C.hill, far),
      dim = tone(mix([100, 116, 160], [98, 110, 160], C.night), C.hill, far),
      band = tone([222, 62, 54], C.hill, far),
      tall = 8.4 * k * popped(py),
      turn = (CALM ? 0.4 : clock * 1.15) + i;
    if (px < -4 * k || px > cam.w + 4 * k) return;
    x.fillStyle = c;
    x.beginPath();
    x.moveTo(px - 0.17 * k, py);
    x.lineTo(px + 0.17 * k, py);
    x.lineTo(px + 0.08 * k, py - tall);
    x.lineTo(px - 0.08 * k, py - tall);
    x.fill();
    x.fillStyle = dim;
    x.beginPath();
    x.moveTo(px + 0.03 * k, py);
    x.lineTo(px + 0.17 * k, py);
    x.lineTo(px + 0.08 * k, py - tall);
    x.lineTo(px + 0.015 * k, py - tall);
    x.fill();
    const l = 3.5 * k * popped(py),
      q = 0.2 * k;
    for (let j = 0; j < 3; j++) {
      const a = turn + (j * TAU) / 3,
        cx = Math.cos(a),
        cy = Math.sin(a),
        to = (u: number, w: number) => x.lineTo(px + cx * l * u - cy * q * w, py - tall + cy * l * u + cx * q * w);
      x.fillStyle = c;
      x.beginPath();
      to(0, 0.5);
      to(0.25, 1);
      to(1, 0.1);
      to(1, -0.1);
      to(0, -0.4);
      x.fill();
      x.fillStyle = band;
      x.beginPath();
      to(0.74, 0.41);
      to(0.88, 0.24);
      to(0.88, -0.13);
      to(0.74, -0.18);
      x.fill();
    }
    disc(px, py - tall, 0.19 * k, c);
    if (C.night > 0.4 && (CALM || (clock * 0.7 + i * 0.13) % 1 < 0.5)) glow(px, py - tall, 0.5 * k, [255, 70, 50], 0.8);
  }
  const WALLS: readonly Colour[] = [
    [244, 236, 220],
    [196, 82, 66],
    [236, 190, 104],
    [148, 176, 190],
  ];
  function house(d: number, lat: number, i: number) {
    const [px, py, k, z] = at(d, lat, 0),
      up = popped(py),
      far = fog(z) * 0.6,
      w = lerp(1.15, 1.6, hash(i, 170)) * k,
      h = 1.35 * k * up,
      roof = 1.05 * k * up;
    if (px < -3 * k || px > cam.w + 3 * k) return;
    const wall = mix(lit(nth(WALLS, Math.floor(hash(i, 171) * 4)), 0.86), C.hill, far),
      cover = tone(lit([92, 62, 66], 0.8), C.hill, far);
    x.fillStyle = cover;
    x.fillRect(px + w * 0.42, py - h - roof * 0.95, w * 0.2, roof * 0.6);
    x.fillStyle = css(wall);
    x.beginPath();
    x.moveTo(px - w, py);
    x.lineTo(px - w, py - h);
    x.lineTo(px, py - h - roof * 0.92);
    x.lineTo(px + w, py - h);
    x.lineTo(px + w, py);
    x.fill();
    x.fillStyle = cover;
    x.beginPath();
    for (const [a, b] of [
      [-1.16, h - 0.04 * k],
      [0, h + roof],
      [1.16, h - 0.04 * k],
      [1.16, h - 0.2 * k],
      [0, h + roof * 0.78],
      [-1.16, h - 0.2 * k],
    ] as const)
      x.lineTo(px + a * w, py - b);
    x.fill();
    const warm = C.night > 0.25,
      pane = warm ? css([255, 206, 110]) : tone(C.high, WHITE, 0.35);
    if (warm && z < 45) glow(px, py - h * 0.62, w * 1.5, [255, 180, 80], 0.32 * C.night);
    x.fillStyle = pane;
    for (const q of [-0.62, 0.3]) x.fillRect(px + q * w, py - h * 0.86, w * 0.34, h * 0.36);
    x.beginPath();
    x.arc(px, py - h - roof * 0.3, w * 0.12, 0, TAU);
    x.fill();
    x.fillStyle = cover;
    x.fillRect(px - w * 0.17, py - h * 0.62, w * 0.34, h * 0.62);
  }
  function snowman(d: number, lat: number) {
    const [px, py, k] = at(d, lat, 0),
      s = k * popped(py),
      white = css(mix(frost(), WHITE, 0.4)),
      dark = css([40, 44, 66]);
    disc(px, py - 0.36 * s, 0.42 * s, white);
    disc(px, py - 0.92 * s, 0.31 * s, white);
    disc(px, py - 1.36 * s, 0.22 * s, white);
    for (const q of [-1, 1]) disc(px + q * 0.075 * s, py - 1.41 * s, 0.026 * s, dark);
    x.fillStyle = css(ORANGE);
    x.beginPath();
    x.moveTo(px, py - 1.39 * s);
    x.lineTo(px + 0.2 * s, py - 1.33 * s);
    x.lineTo(px, py - 1.31 * s);
    x.fill();
    x.fillStyle = dark;
    x.fillRect(px - 0.25 * s, py - 1.58 * s, 0.5 * s, 0.05 * s);
    x.fillRect(px - 0.16 * s, py - 1.86 * s, 0.32 * s, 0.3 * s);
  }
  /** Flakes fall beside the road, never on it. */
  function flakes(rd: number) {
    const a = land(rd + 6, 3);
    if (!a || CALM) return;
    x.fillStyle = css(WHITE, 0.85 * a);
    x.beginPath();
    for (let i = 0; i < 70; i++) {
      const s = i % 2 ? 1 : -1,
        z = ((((hash(i, 180) * 26 - view.d) % 26) + 26) % 26) - 2,
        y = 5.5 * (1 - ((clock * lerp(0.1, 0.2, hash(i, 181)) + hash(i, 182)) % 1));
      const [px, py, k] = at(view.d + z, s * (ROAD + 0.5 + 9 * hash(i, 183)) + 0.3 * Math.sin(clock + i), y),
        r = clamp(k * 0.026, 0.8, 4);
      x.moveTo(px + r, py);
      x.arc(px, py, r, 0, TAU);
    }
    x.fill();
  }

  /* ---- signs along the road ---- */
  const print = (text: string, cx: number, cy: number, size: number, colour: string) => {
    x.font = `600 ${size}px ${font}`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillStyle = colour;
    x.fillText(text, cx, cy);
    x.textBaseline = "alphabetic";
  };
  /** A chain of lamps between two places of the screen; `on(i)` says how bright each one shines. */
  function chain(ax: number, ay: number, bx: number, by: number, sag: number, n: number, size: number, on: (i: number) => number) {
    pen(css(INK, 0.55), Math.max(1, size * 0.045));
    x.beginPath();
    x.moveTo(ax, ay);
    x.quadraticCurveTo((ax + bx) / 2, (ay + by) / 2 + sag * 2, bx, by);
    x.stroke();
    for (let i = 0; i < n; i++) {
      const q = (i + 0.5) / n,
        a = on(i),
        px = lerp(ax, bx, q),
        py = lerp(ay, by, q) + 4 * sag * q * (1 - q);
      if (a <= 0) disc(px, py, size * 0.12, tone(INK, WHITE, 0.45));
      else x.drawImage(bulb, px - (size * a) / 2, py - (size * a) / 2, size * a, size * a);
    }
  }
  /** Every 500 metres: a sign high above the road, with the name of the land behind it. Its lamps go on as we come. */
  function gate(d: number) {
    const wide = ROAD + 0.8,
      [lx, ly, k, z] = at(d, -wide, 0),
      rx = lx + wide * 2 * k,
      up = popped(ly),
      high = 6 * k * up;
    if (z < -2 || z > 90) return;
    x.globalAlpha = z < -0.5 ? clamp((z + 2) / 1.5, 0, 1) : 1;
    const c = tone([52, 58, 84], C.hill, fog(z) * 0.4),
      mid = (lx + rx) / 2,
      w = 3.7 * k,
      h = 1.24 * k;
    for (const px of [lx, rx]) block(px - 0.09 * k, ly - high, 0.18 * k, high, 0.08 * k, c);
    block(lx - 0.09 * k, ly - high, rx - lx + 0.18 * k, 0.15 * k, 0.07 * k, c);
    chain(lx, ly - high + 0.2 * k, rx, ly - high + 0.2 * k, 0.32 * k * up, 11, 0.85 * k, (i) => (CALM || z < 34 - i * 0.5 ? 1 : 0));
    block(mid - w / 2, ly - high - 0.42 * k, w, h * up, 0.16 * k, tone(INK, C.hill, fog(z) * 0.3));
    print(number(d) + "\u202fm", mid, ly - high - 0.42 * k + h * 0.38 * up, 0.56 * k * up, "#fff");
    print(nth(NAMED, Math.floor(d / MILE) % LANDS), mid, ly - high - 0.42 * k + h * 0.78 * up, 0.27 * k * up, "#ffd27a");
    x.globalAlpha = 1;
  }
  function cloth(cx: number, cy: number, w: number, h: number, colour: string) {
    x.fillStyle = colour;
    x.beginPath();
    const y = (q: number) => (CALM ? 0 : Math.sin(clock * 7 - q * 5) * 0.09 * h * q);
    for (let i = 0; i <= 8; i++) x.lineTo(cx + (w * i) / 8, cy + y(i / 8));
    x.lineTo(cx + w * 0.8, cy + h / 2 + y(0.9));
    for (let i = 8; i >= 0; i--) x.lineTo(cx + (w * i) / 8, cy + h + y(i / 8));
    x.fill();
  }
  /** A flag at the longest way somebody ever came. */
  function flag(d: number) {
    const [px, py, k, z] = at(d, ROAD + 0.95, 0),
      up = popped(py),
      s = k * up;
    if (z < -2.5 || z > 80) return;
    x.globalAlpha = z < -0.5 ? clamp((z + 2.5) / 2, 0, 1) : 1;
    block(px - 0.05 * s, py - 3.1 * s, 0.1 * s, 3.1 * s, 0.05 * s, tone([60, 64, 88], [150, 160, 200], C.night));
    cloth(px + 0.04 * s, py - 3.05 * s, 1.7 * s, 0.95 * s, css(ORANGE));
    block(px - 0.75 * s, py - 1.62 * s, 1.5 * s, 0.56 * s, 0.1 * s, css(INK));
    print(number(d) + "\u202fm", px, py - 1.33 * s, 0.32 * s, "#fff");
    x.globalAlpha = 1;
  }

  /* ---- weather: only in the sky and over the lake, never between us and the road ---- */
  /** Northern lights: two curtains of narrow stripes that sway. */
  function aurora(water: number, size: number) {
    const a = sky.aurora ? clamp(sky.share("night") * 2 - 1, 0, 1) * (isDark ? 0.8 : 1) : 0;
    if (!a) return;
    const time = CALM ? 3 : clock * 0.22,
      step = Math.max(8, cam.w / 110);
    for (const [n, colour, high, from] of [
      [0, [70, 235, 170], 0.62, 0.34],
      [1, [150, 120, 255], 0.5, 0.52],
    ] as const) {
      const tall = size * high,
        g = x.createLinearGradient(0, -tall, 0, 0);
      for (const [q, v] of [
        [0, 0],
        [0.45, 0.16],
        [0.86, 0.5],
        [1, 0],
      ] as const)
        g.addColorStop(q, css(colour, v));
      x.fillStyle = g;
      for (let px = 0; px < cam.w; px += step) {
        const u = px / cam.w,
          foot = water - size * from + size * 0.1 * Math.sin(u * 7 + time * 2 + n * 2) + size * 0.05 * Math.sin(u * 17 - time * 3);
        x.globalAlpha = a * clamp(noise(u * 9 + time + n * 30, 191) * 1.5 - 0.35, 0, 1) * lerp(0.75, 1, noise(u * 70 + n * 9, 192));
        x.setTransform(cam.d, 0, 0, cam.d, px * cam.d, foot * cam.d);
        x.fillRect(0, -tall, step + 0.6, tall);
      }
    }
    x.setTransform(cam.d, 0, 0, cam.d, 0, 0);
    x.globalAlpha = 1;
  }
  function mist(water: number, size: number) {
    const a = sky.share("mist");
    if (a < 0.02) return;
    for (let i = 0; i < 4; i++) {
      const y = water - size * lerp(0.24, -0.04, i / 3),
        h = size * lerp(0.15, 0.1, i / 3),
        go = CALM ? 0 : Math.sin(clock * 0.07 + i * 2) * 60;
      x.save();
      x.translate(cam.w * lerp(0.2, 0.8, hash(i, 195)) + go + cam.turn * 0.5, y);
      x.scale(cam.w * 0.62, h);
      glow(0, 0, 1, mix(WHITE, C.low, 0.25), 0.8 * a);
      x.restore();
    }
  }
  /** Shooting stars. */
  let star: { from: number; s: number; x: number; y: number } | null = null,
    starAt = 0;
  function falling(water: number, size: number) {
    if (CALM || mode !== "run" || grow < 1) return;
    if (!star && C.stars > 0.75 && clock > starAt) {
      star = {
        from: clock,
        s: Math.random() < 0.5 ? -1 : 1,
        x: cam.w * lerp(0.2, 0.8, Math.random()),
        y: water - size * lerp(0.62, 0.85, Math.random()),
      };
      starAt = clock + lerp(4, 11, Math.random());
    }
    if (!star) return;
    const { x: sx, y: sy } = star,
      q = (clock - star.from) / 0.75,
      k = clamp(q, 0, 1),
      way = star.s * size * 0.5,
      at = (k: number) => [sx + way * k, sy + size * 0.2 * k ** 1.25] as const,
      [px, py] = at(k),
      [qx, qy] = at(Math.max(0, k - 0.2)),
      a = Math.sin(Math.PI * Math.min(1, k * 1.04)) ** 0.5;
    const g = x.createLinearGradient(qx, qy, px, py);
    g.addColorStop(0, css(WHITE, 0));
    g.addColorStop(1, css(WHITE, 0.95 * a));
    x.strokeStyle = g;
    x.lineCap = "round";
    x.lineWidth = 2;
    x.beginPath();
    x.moveTo(qx, qy);
    x.lineTo(px, py);
    x.stroke();
    glow(px, py, 12, WHITE, 0.8 * a);
    if (q >= 1) star = null;
  }

  /* ---- visitors: now and then somebody else is out here ---- */
  /** Who comes by day and by night (often named: comes often), and for how many seconds. The lake has a secret. */
  const DAYS: readonly Visitor[] = ["birds", "birds", "birds", "balloon", "balloon", "deer", "deer", "deer", "train", "train", "secret"];
  const NIGHTS: readonly Visitor[] = [
    "bats",
    "bats",
    "bats",
    "bats",
    "fireflies",
    "fireflies",
    "fireflies",
    "train",
    "train",
    "deer",
    "secret",
  ];
  let guest: Guest | null = null,
    guestAt = 0,
    lastGuest: Visitor | "" = "";
  function invite(kind: Visitor) {
    const s = Math.random() < 0.5 ? -1 : 1;
    guest = { kind, s, from: clock, n: Math.floor(Math.random() * 1e6), u: Math.random(), d: play.r.d + (kind === "deer" ? 78 : 8) };
    lastGuest = kind;
    guestAt = clock + STAYS[kind] + lerp(7, 17, Math.random());
  }
  function visits() {
    if (CALM || mode !== "run" || grow < 1) return;
    if (guest && (clock - guest.from > STAYS[guest.kind] || (guest.kind === "deer" && guest.d < play.r.d - 8))) guest = null;
    if (guest || clock < guestAt) return;
    const list: readonly Visitor[] = C.night > 0.7 ? NIGHTS : C.night < 0.35 ? DAYS : ["train", "deer"],
      left = list.filter((k) => k !== lastGuest);
    invite(nth(left, Math.floor(Math.random() * left.length)));
  }
  function bat(px: number, py: number, s: number, f: number) {
    x.save();
    x.translate(px, py);
    x.scale(s, s);
    x.beginPath();
    for (const q of [-1, 1]) {
      const ty = -0.5 * f;
      x.moveTo(0, -0.12);
      x.quadraticCurveTo(q * 0.4, -0.34 + ty * 0.7, q, ty);
      x.quadraticCurveTo(q * 0.86, ty * 0.6 + 0.02, q * 0.72, ty * 0.6 + 0.24);
      x.quadraticCurveTo(q * 0.58, ty * 0.4 + 0.02, q * 0.4, ty * 0.3 + 0.24);
      x.quadraticCurveTo(q * 0.26, 0.06, 0, 0.26);
      x.moveTo(q * 0.02, -0.14);
      x.lineTo(q * 0.12, -0.36);
      x.lineTo(q * 0.16, -0.08);
    }
    x.ellipse(0, 0.02, 0.15, 0.25, 0, 0, TAU);
    x.fill();
    x.restore();
  }
  /** Each visitor belongs to one layer of the picture: the sky behind the mountains, the far shore, or the air in front. */
  function visitor(layer: "sky" | "shore" | "front", water: number, size: number) {
    if (!guest) return;
    const { kind, s, n, u } = guest,
      age = clock - guest.from,
      k = age / STAYS[kind],
      w = cam.w;
    if (layer === "sky" && kind === "balloon") {
      const r = clamp(size * 0.075, 18, 40),
        px = w * (0.5 + s * lerp(0.2, 0.36, u)) + cam.turn * 0.8 + s * 40 * k,
        py = lerp(water + r * 2, cam.low - r * 5, k),
        warm = lit([250, 244, 230], 0.5);
      if (C.night > 0.4) glow(px, py, r * 2, [255, 170, 80], 0.5);
      x.save();
      x.beginPath();
      x.arc(px, py, r, Math.PI * 0.86, Math.PI * 2.14);
      x.quadraticCurveTo(px + r * 0.62, py + r * 1.05, px + r * 0.24, py + r * 1.42);
      x.lineTo(px - r * 0.24, py + r * 1.42);
      x.quadraticCurveTo(px - r * 0.62, py + r * 1.05, px - r * 0.9, py + r * 0.43);
      x.fillStyle = css(warm);
      x.fill();
      x.clip();
      x.fillStyle = css(lit(ORANGE, 0.5));
      for (const [a, b] of [
        [-0.62, 0.17],
        [0, 0.24],
        [0.62, 0.17],
      ] as const) {
        x.beginPath();
        x.ellipse(px + a * r, py + r * 0.2, b * r, r * 1.3, 0, 0, TAU);
        x.fill();
      }
      x.restore();
      pen(css(lit([90, 70, 60]), 0.8), 1);
      x.beginPath();
      for (const q of [-1, 1]) {
        x.moveTo(px + q * r * 0.22, py + r * 1.42);
        x.lineTo(px + q * r * 0.16, py + r * 1.75);
      }
      x.stroke();
      block(px - r * 0.2, py + r * 1.74, r * 0.4, r * 0.3, r * 0.07, css(lit([122, 84, 58], 0.6)));
    }
    if (layer === "shore" && kind === "train") {
      const long = clamp(size * 0.1, 26, 52),
        h = long * 0.27,
        cars = 6,
        y = water - h - 1,
        front = lerp(-20, w + cars * long + 20, k);
      for (let i = 0; i < cars; i++) {
        const left = s > 0 ? front - (i + 1) * long : w - front + i * long,
          first = !i;
        x.fillStyle = css(lit(first ? [214, 74, 52] : [238, 232, 220], 0.7));
        x.beginPath();
        x.roundRect(left + 1, y, long - 2, h, first ? (s > 0 ? [2, h * 0.7, 1, 2] : [h * 0.7, 2, 2, 1]) : 2);
        x.fill();
        x.fillStyle = C.night > 0.3 ? css([255, 214, 120]) : css(lit([70, 92, 130]));
        for (let j = 0; j < 4; j++) x.fillRect(left + long * (0.13 + j * 0.2), y + h * 0.24, long * 0.13, h * 0.32);
        if (C.night > 0.3) {
          x.fillStyle = css([255, 200, 100], 0.22);
          x.fillRect(left + 3, water + 3, long - 6, h * 0.8);
        }
      }
    }
    if (layer === "front" && kind === "secret") {
      /* Something long and friendly looks out of the lake and dives again. */
      const px = w * (0.5 + s * 0.27) + cam.turn + s * age * 9,
        up = Math.sin(clamp(k, 0, 1) * Math.PI) ** 0.6,
        q = clamp(size * 0.055, 14, 30),
        foot = water + size * 0.12;
      x.save();
      x.beginPath();
      x.rect(0, 0, w, foot);
      x.clip();
      x.fillStyle = css(mix(C.earth, lit([70, 130, 110]), 0.6));
      x.beginPath();
      for (const [a, r, b] of [
        [0, 0.9, 0.1],
        [1.9, 0.7, 0.6],
        [3.4, 0.45, 1.3],
      ] as const) {
        const cy = foot + q * (1.2 - up * 1.05) + Math.sin(clock * 2 + b) * 2;
        x.moveTo(px - s * a * q + r * q, cy);
        x.ellipse(px - s * a * q, cy, r * q, r * q * 0.95, 0, 0, TAU);
      }
      x.fill();
      const hy = foot + q * (2.6 - up * 4.4),
        hx = px + s * q * 1.5;
      pen(x.fillStyle, q * 0.42);
      x.beginPath();
      x.moveTo(px + s * q * 0.5, foot + q);
      x.quadraticCurveTo(px + s * q * 1.6, lerp(foot + q, hy, 0.5), hx, hy);
      x.lineTo(hx + s * q * 0.45, hy + q * 0.12);
      x.stroke();
      disc(hx + s * q * 0.12, hy - q * 0.05, q * 0.075, "#fff");
      x.restore();
      x.fillStyle = css(WHITE, 0.35 * up);
      x.fillRect(px - q * 4.2, foot, q * 8.4, 1.5);
    }
    if (layer === "front" && kind === "birds") {
      const px = s > 0 ? lerp(-90, w + 90, k) : lerp(w + 90, -90, k),
        py = Math.max(cam.low + 46, water - size * lerp(0.5, 0.78, u)) + Math.sin(k * 5) * 14,
        q = clamp(size * 0.022, 6, 11);
      pen(tone(C.earth, C.high, 0.15), q * 0.24);
      x.beginPath();
      for (let i = 0; i < 7; i++) {
        const row = Math.ceil(i / 2),
          side = i % 2 ? 1 : -1,
          bx = px - s * row * q * 2.9,
          by = py + side * row * q * 1.35,
          f = Math.sin(clock * 7 - i * 0.9) * 0.5;
        x.moveTo(bx - q, by - f * q);
        x.quadraticCurveTo(bx - q * 0.35, by - q * 0.42 - f * q * 0.3, bx, by);
        x.quadraticCurveTo(bx + q * 0.35, by - q * 0.42 - f * q * 0.3, bx + q, by - f * q);
      }
      x.stroke();
    }
    if (layer === "front" && kind === "bats") {
      /* They circle around the moon and then fly over us, always above the road. */
      const [mx, my, r] = moonAt ?? [w * 0.7, water - size * 0.5, 24],
        floor = water - size * 0.06;
      x.fillStyle = css(mix(INK, [0, 0, 0], 0.5));
      for (let i = 0; i < 15; i++) {
        const q = (m: number) => hash(n + i, 200 + m),
          late = q(0) * 1.4,
          a = q(1) * TAU + s * age * lerp(1.1, 1.9, q(2)),
          wide = r * lerp(1.3, 4.4, q(3));
        const come = ease(clamp((age - late) / 1.8, 0, 1)),
          go = clamp((age - 5.6 - late) / 3.4, 0, 1) ** 1.7;
        const cx = mx + Math.cos(a) * wide * 1.35,
          cy = my + Math.sin(a) * wide * 0.62,
          out = q(4) < 0.5 ? -1 : 1;
        const px = lerp(lerp(s > 0 ? -60 : w + 60, cx, come), w / 2 + out * w * lerp(0.15, 0.75, q(5)), go),
          py = lerp(lerp(my - 60 + 120 * q(6), cy, come), -80, go);
        bat(
          px,
          Math.min(py, floor),
          lerp(r * lerp(0.3, 0.55, q(7)), cam.k * 0.62, go),
          Math.sin(clock * lerp(15, 21, q(2)) * (1 - go * 0.4) + i),
        );
      }
    }
  }
  /** Visitors that stand in the world itself: a deer at the edge of the wood, and fireflies over the meadow. */
  function neighbours(add: Add) {
    if (!guest) return;
    const { kind, n, d: from } = guest,
      age = clock - guest.from;
    if (kind === "deer") {
      const q = guest;
      add(q.d, () => deer(q));
    }
    if (kind === "fireflies")
      for (let i = 0; i < 40; i++) {
        const q = (m: number) => hash(n + i, 210 + m),
          d = play.r.d + 2.5 + ((((q(0) * 30 - play.r.d + from) % 30) + 30) % 30),
          lat = (i % 2 ? 1 : -1) * (ROAD + 0.8 + 5 * q(1)) + 0.4 * Math.sin(clock * 0.9 + i);
        add(d, () => {
          const [px, py, k] = at(d, lat, 0.4 + 1.3 * q(2) + 0.2 * Math.sin(clock * 1.3 + i * 2)),
            a = Math.max(0, Math.sin(clock * lerp(1.4, 2.4, q(3)) + i)) * clamp(age, 0, 1) * clamp(STAYS.fireflies - age, 0, 1);
          if (a < 0.05 || px < 0 || px > cam.w) return;
          glow(px, py, clamp(k * 0.34, 8, 34), [196, 255, 110], 0.95 * a);
          disc(px, py, clamp(k * 0.036, 1.6, 4), css([244, 255, 200], a));
        });
      }
  }
  function deer(q: Guest) {
    const side = q.s,
      z0 = q.d - play.r.d,
      run = clamp((13 - z0) / 11, 0, 1),
      lat = side * (ROAD + lerp(1.6, 2.6, q.u) + run * run * 7),
      [px, py, k, z] = at(q.d + run * 4, lat, CALM ? 0 : Math.abs(Math.sin(run * 9)) * 0.55 * (run > 0 ? 1 : 0));
    if (z < -2 || z > 74) return;
    const s = 1.05 * k * popped(py),
      up = clamp((30 - z0) / 6, 0, 1),
      haze = (c: Colour, q: number) => tone(lit(c, q), C.hill, fog(z) * 0.4),
      body = haze([158, 100, 60], 0.75),
      pale = haze([236, 214, 184], 0.75),
      f = run ? Math.sin(run * 18) * 0.2 : 0;
    const hx = lerp(0.86, 0.72, up),
      hy = lerp(-0.34, -1.16, up);
    x.save();
    x.translate(px, py);
    x.scale(s * side, s);
    pen(haze([104, 68, 46], 0.7), 0.075);
    x.beginPath();
    for (const [a, b] of [
      [-0.4, -1],
      [-0.29, 1],
      [0.27, 1],
      [0.37, -1],
    ] as const) {
      x.moveTo(a, -0.6);
      x.lineTo(a + f * b, 0);
    }
    x.stroke();
    x.fillStyle = pale;
    x.beginPath();
    x.ellipse(-0.53, -0.82, 0.08, 0.12, 0.5, 0, TAU);
    x.fill();
    x.fillStyle = body;
    x.beginPath();
    x.ellipse(0, -0.72, 0.52, 0.215, -0.05, 0, TAU);
    x.ellipse(-0.3, -0.72, 0.23, 0.225, 0, 0, TAU);
    x.fill();
    x.beginPath();
    x.moveTo(0.2, -0.9);
    x.quadraticCurveTo(0.42, lerp(-0.7, -0.98, up), hx - 0.09, hy - 0.06);
    x.lineTo(hx + 0.03, hy + 0.08);
    x.quadraticCurveTo(0.56, lerp(-0.42, -0.8, up), 0.46, -0.6);
    x.fill();
    x.beginPath();
    x.ellipse(hx + 0.07, hy + 0.02, 0.18, 0.088, 0.42, 0, TAU);
    x.fill();
    x.beginPath();
    x.ellipse(hx - 0.13, hy - 0.09, 0.11, 0.042, 0.5, 0, TAU);
    x.fill();
    pen(haze([222, 200, 166], 0.6), 0.036);
    x.beginPath();
    for (const a of [0, 0.09]) {
      x.moveTo(hx - 0.04 + a * 0.4, hy - 0.07);
      x.quadraticCurveTo(hx - 0.2 + a, hy - 0.2, hx - 0.1 + a, hy - 0.42);
      x.moveTo(hx - 0.13 + a, hy - 0.23);
      x.lineTo(hx + 0.03 + a, hy - 0.32);
    }
    x.stroke();
    disc(hx + 0.2, hy + 0.09, 0.03, css([30, 24, 30]));
    disc(hx + 0.05, hy - 0.02, 0.02, css([20, 20, 30]));
    x.restore();
  }

  /* ---- a new record: the whole road celebrates ---- */
  const GOLD: readonly Colour[] = [
    [255, 200, 60],
    [255, 122, 34],
    [255, 255, 255],
    [120, 190, 255],
  ];
  const party = () => mode === "over" && result.fresh && result.party > 0;
  /** Lamps between the posts go on one after the other, from the robot to the horizon. */
  function lights(add: Add, rd: number) {
    if (!party()) return;
    const age = clock - result.party,
      from = Math.floor((view.d - 3) / 6.4);
    for (let i = from; i * 6.4 < rd + 58; i++)
      for (const s of [-1, 1])
        add(i * 6.4 + 3.2, () => {
          const a = at(i * 6.4, s * (ROAD + 0.42), 1.5),
            b = at((i + 1) * 6.4, s * (ROAD + 0.42), 1.5);
          if (b[3] < -2.5) return;
          for (const p of [a, b]) {
            pen(tone([70, 76, 104], C.hill, fog(p[3]) * 0.5), Math.max(1, 0.06 * p[2]));
            x.beginPath();
            x.moveTo(p[0], p[1]);
            x.lineTo(p[0], p[1] + 1.5 * p[2]);
            x.stroke();
          }
          chain(a[0], a[1], b[0], b[1], 0.28 * b[2], 5, 0.9 * lerp(a[2], b[2], 0.6), (j) =>
            CALM ? 1 : spring(clamp(age * 5 - (i - from) * 0.9 - j * 0.18, 0, 1)) * (0.92 + 0.08 * Math.sin(clock * 4 + i * 2 + j)),
          );
        });
  }
  /** Fireworks beside the number, some at once and then fewer and fewer. */
  function fireworks() {
    if (!party() || CALM) return;
    const age = clock - result.party;
    for (let i = 0; i < 9; i++) {
      const from = 0.15 + i * 0.42 + i * i * 0.055,
        q = age - from,
        life = 1.5;
      if (q < 0 || q > life) continue;
      if (!result.shot || result.shot <= i) {
        result.shot = i + 1;
        music.play("pop");
      }
      const s = i % 2 ? 1 : -1,
        slim = cam.w < 640,
        size = Math.min(cam.w, cam.h) * (slim ? 0.11 : lerp(0.13, 0.2, hash(i, 232))),
        far = size * (1 - Math.exp(-q * 4.2)),
        px = cam.w / 2 + s * Math.min(cam.w * 0.47, Math.max(cam.w * lerp(0.27, 0.42, hash(result.score + i, 230)), 225 + size)),
        py = cam.h * lerp(0.13, slim ? 0.22 : 0.36, hash(result.score + i, 231)),
        a = clamp((life - q) * 1.6, 0, 1),
        c = nth(GOLD, i % 4);
      glow(px, py, far * 1.3, c, 0.5 * clamp(1 - q * 1.6, 0, 1));
      for (const [n, wide, colour] of [
        [34, 2.4, c],
        [16, 1.8, mix(c, WHITE, 0.6)],
      ] as const) {
        pen(css(colour, a), wide);
        x.beginPath();
        for (let j = 0; j < n; j++) {
          const b = ((j + hash(j, 233) * 0.7) / n) * TAU,
            r = far * (n < 20 ? 0.5 : 1) * lerp(0.72, 1.06, hash(i * 40 + j, 234)),
            back = lerp(0.35, 0.9, clamp(q / life, 0, 1)),
            sink = (slim ? 18 : 46) * q * q;
          x.moveTo(px + Math.cos(b) * r * back, py + Math.sin(b) * r * back + sink * back);
          x.lineTo(px + Math.cos(b) * r, py + Math.sin(b) * r + sink);
        }
        x.stroke();
      }
    }
  }

  /* ---- things on the road: drawn in robot heights, the foot at 0, upwards is minus ---- */
  function board(left: number, top: number, w: number, h: number, base: string, stripe: string) {
    x.save();
    x.beginPath();
    x.roundRect(left, top, w, h, 0.07);
    x.fillStyle = base;
    x.fill();
    x.clip();
    x.fillStyle = stripe;
    x.beginPath();
    for (let q = left - h; q < left + w; q += 0.36) {
      x.moveTo(q, top + h);
      x.lineTo(q + 0.18, top + h);
      x.lineTo(q + 0.18 + h, top);
      x.lineTo(q + h, top);
      x.closePath();
    }
    x.fill();
    x.fillStyle = css([20, 24, 40], 0.1);
    x.fillRect(left, top + h * 0.78, w, h * 0.22);
    x.restore();
  }
  /** Things come out of the haze one after the other. Close to the crest nothing stands in front of something else yet. */
  const haze = (z: number, from: number, whole: number) => clamp((from - z) / (from - whole), 0, 1);
  /** A thing the battery has hit flies ahead of the robot for a moment. */
  const flown = (q: Obstacle) => (q.gone && q.way && !q.fled ? (play.r.t - q.gone) * play.r.v * 1.2 : 0);
  function thing(q: Obstacle) {
    const away = q.gone ? play.r.t - q.gone : 0,
      fly = q.fled ? 0 : away * q.way,
      flee = q.fled ? away : 0,
      last = flee ? 0.95 : 0.75;
    if (q.stuck || away > (q.way ? last : 0.3)) return;
    /* What the horn has scared stands still for a moment, then it runs off the road on two small feet. */
    const lat = q.x + fly * 7 + q.way * 11 * Math.max(0, flee - 0.12) ** 1.6,
      [px, py, k, z] = at(
        q.d + flown(q),
        lat,
        fly ? 5.5 * away - 6 * away * away : flee && !CALM ? Math.abs(Math.sin(flee * 19)) * 0.2 : 0,
      ),
      n = C.night,
      up = popped(py) * (away && !q.way ? 1 - away / 0.3 : 1);
    if (z < -3 || up <= 0 || z > 44) return;
    const veil = (z < -1 ? clamp((z + 3) / 2, 0, 1) : haze(z, 44, 37)) * (fly || flee ? clamp((last - away) * 5, 0, 1) : 1),
      ink = tone([39, 39, 46], [134, 146, 182], n * 0.6),
      white = tone(WHITE, [220, 227, 248], n),
      orange = tone(ORANGE, [255, 122, 40], n);
    x.save();
    x.globalAlpha = veil;
    /* The sun stands ahead, so every shadow falls towards us. */
    const long = q.kind === "l" ? 0.7 : 1.5,
      s = at(q.d - long, lat - 0.22, 0);
    x.fillStyle = css(C.earth, fly ? 0 : lerp(0.2, 0.3, n));
    x.beginPath();
    x.moveTo(px - 0.6 * k, py);
    x.lineTo(px + 0.6 * k, py);
    x.lineTo(s[0] + 0.6 * s[2], s[1]);
    x.lineTo(s[0] - 0.6 * s[2], s[1]);
    x.fill();
    x.translate(px, py);
    if (q.tip > 0) {
      x.rotate(Math.sin(clock * 34) * 0.05 * q.tip * (CALM ? 0 : 1));
      q.tip = Math.max(0, q.tip - 0.02);
    }
    if (fly) {
      x.translate(0, -0.6 * k);
      x.rotate(fly * 9);
      x.translate(0, 0.6 * k);
    }
    if (flee) x.rotate(q.way * 0.16 * clamp(flee * 6, 0, 1));
    x.scale(k, k * up);
    x.lineCap = "round";
    if (flee)
      for (const s of [-1, 1]) {
        const a = Math.sin(flee * 38) * s,
          foot = s * 0.24 + a * 0.16,
          low = 0.16 - Math.max(0, a) * 0.12;
        stroke(0.09, ink, s * 0.24, -0.2, foot, low);
        stroke(0.09, ink, foot, low, foot + q.way * 0.13, low);
      }
    if (q.duck) rubber(q, q.duck);
    else if (q.kind === "b") {
      x.fillStyle = ink;
      for (const s of [-1, 1]) {
        x.beginPath();
        x.roundRect(s * 0.655 - 0.045, -1.52, 0.09, 1.52, 0.03);
        x.fill();
        x.beginPath();
        x.roundRect(s * 0.655 - 0.11, -0.06, 0.22, 0.06, 0.02);
        x.fill();
      }
      board(-0.71, -1.36, 1.42, 0.5, tone([255, 196, 38], [255, 206, 84], n), tone([39, 39, 46], [52, 50, 66], n));
    } else {
      const high = q.kind === "h",
        tall = high ? 1.62 : 0.72;
      x.fillStyle = ink;
      for (const s of [-1, 1]) {
        x.beginPath();
        x.roundRect(s * 0.4 - 0.045, -tall, 0.09, tall, 0.03);
        x.fill();
        x.beginPath();
        x.roundRect(s * 0.4 - 0.17, -0.07, 0.34, 0.07, 0.03);
        x.fill();
      }
      if (high) {
        x.beginPath();
        x.roundRect(-0.66, -1.66, 1.32, 1.5, 0.09);
        x.fill();
        for (const y of [-1.62, -1.13, -0.64]) board(-0.62, y, 1.24, 0.44, white, orange);
        const on = CALM || (clock * 1.5) % 1 < 0.55;
        for (const s of [-1, 1]) {
          disc(s * 0.42, -1.76, 0.1, on === s > 0 || CALM ? css([255, 176, 46]) : tone([150, 84, 24], [120, 70, 40], n));
        }
      } else board(-0.62, -0.62, 1.24, 0.46, white, orange);
    }
    if (flee)
      for (const s of [-1, 1]) {
        const y = q.kind === "l" ? -0.6 : q.kind === "b" ? -1.34 : -1.6;
        disc(s * 0.17, y, 0.15, "#fff");
        disc(s * 0.17 + q.way * 0.05, y, 0.065, "#10131f");
      }
    x.restore();
    if (q.kind === "h" && !away && !q.duck) {
      const s = CALM || (clock * 1.5) % 1 < 0.55 ? 1 : -1;
      x.globalAlpha = veil;
      glow(px + s * 0.42 * k, py - 1.76 * k * up, k * 0.45, [255, 160, 50], lerp(0.45, 0.7, n));
      x.globalAlpha = 1;
    }
  }
  /** The magic hat was here: a rubber duck, as large as the barrier it was. It looks to the middle of the road. */
  function rubber(q: Obstacle, since: number) {
    const s = (CALM ? 1 : spring(clamp((play.r.t - since) * 2.6, 0, 1))) * (q.kind === "h" ? 1.3 : 1),
      to = q.lane === 2 ? -1 : 1,
      body = css(lit([255, 214, 48], 0.4));
    x.scale(s * to, s);
    if (!CALM) x.rotate(Math.sin(clock * 5 + q.d) * 0.06);
    x.fillStyle = body;
    x.beginPath();
    x.moveTo(-0.58, -0.56);
    x.quadraticCurveTo(-0.52, -0.02, 0, -0.02);
    x.quadraticCurveTo(0.5, -0.02, 0.48, -0.36);
    x.quadraticCurveTo(0.42, -0.6, 0.1, -0.56);
    x.quadraticCurveTo(-0.3, -0.5, -0.58, -0.56);
    x.fill();
    disc(0.16, -0.78, 0.29, body);
    x.fillStyle = css(lit([240, 170, 24], 0.4));
    x.beginPath();
    x.ellipse(-0.1, -0.3, 0.24, 0.13, 0.25, 0, TAU);
    x.fill();
    x.fillStyle = css(lit([255, 122, 40], 0.4));
    x.beginPath();
    x.ellipse(0.47, -0.74, 0.15, 0.07, 0.1, 0, TAU);
    x.fill();
    disc(0.25, -0.87, 0.06, "#10131f");
    disc(0.27, -0.89, 0.02, "#fff");
    x.fillStyle = css(WHITE, 0.5);
    x.beginPath();
    x.ellipse(0.04, -0.95, 0.09, 0.05, -0.6, 0, TAU);
    x.fill();
  }
  function beacon(g: Gap) {
    if (g.full) return;
    const [px, py, k, z] = at(g.a - 0.12, 0, 0),
      up = popped(py);
    if (z < -3 || z > 44) return;
    const a = CALM || (clock * 1.5) % 1 < 0.55 ? 1 : 0.3,
      ink = tone([39, 39, 46], [134, 146, 182], C.night * 0.6);
    /* Where two gaps meet, no light stands between them. */
    const edges: number[] = [];
    if (!joined(g, -1)) edges.push(g.lane ? g.x - LANE / 2 + 0.1 : 0.1 - ROAD);
    if (!joined(g, 1)) edges.push(g.lane < 2 ? g.x + LANE / 2 - 0.1 : ROAD - 0.1);
    x.globalAlpha = z < -1 ? clamp((z + 3) / 2, 0, 1) : haze(z, 44, 37);
    for (const e of edges) {
      const bx = px + e * k;
      x.fillStyle = ink;
      x.beginPath();
      x.roundRect(bx - 0.035 * k, py - 0.34 * k * up, 0.07 * k, 0.34 * k * up, 0.02 * k);
      x.fill();
      glow(bx, py - 0.42 * k * up, k * 0.4, ORANGE, a * 0.55);
      disc(bx, py - 0.42 * k * up, k * 0.085 * up, tone([120, 50, 20], [255, 120, 30], a));
    }
    x.globalAlpha = 1;
  }
  /** The lamp is painted once per brightness of the night and then only copied: there are many of them. */
  const bulb = document.createElement("canvas"),
    pool = document.createElement("canvas");
  let painted = -1;
  function paintBulb() {
    if (Math.abs(painted - C.night) < 0.03) return;
    painted = C.night;
    bulb.width = bulb.height = 192;
    const b = brush(bulb),
      r = 27;
    b.clearRect(0, 0, 192, 192);
    const halo = b.createRadialGradient(96, 96, 0, 96, 96, 96),
      a = lerp(0.6, 0.85, C.night);
    for (const [q, v] of SOFT) halo.addColorStop(q, css([255, 186, 60], a * v));
    b.fillStyle = halo;
    b.fillRect(0, 0, 192, 192);
    const g = b.createRadialGradient(88, 86, 3, 96, 96, r);
    g.addColorStop(0, "#fffbe8");
    g.addColorStop(0.55, "#ffd45e");
    g.addColorStop(1, "#f59e0b");
    b.fillStyle = g;
    b.beginPath();
    b.arc(96, 96, r, 0, TAU);
    b.fill();
    b.fillStyle = tone([63, 63, 70], [150, 160, 190], C.night * 0.5);
    b.beginPath();
    b.roundRect(84, 60, 24, 13, 4);
    b.fill();
    /* What it throws on the road: a small shadow by day, a pool of light at night. */
    pool.width = pool.height = 96;
    const c = brush(pool),
      spot = c.createRadialGradient(48, 48, 0, 48, 48, 48),
      warm = mix(C.earth, [255, 196, 96], C.night);
    for (const [q, v] of SOFT) spot.addColorStop(q, css(warm, lerp(0.42, 0.5, C.night) * v));
    c.fillStyle = spot;
    c.fillRect(0, 0, 96, 96);
  }
  function lamp(l: Lamp) {
    const [px, py, k, z] = at(l.d, l.x, l.y + (CALM ? 0 : Math.sin(clock * 2.4 + l.d) * 0.03));
    if (z < -2.5 || z > 30) return;
    const foot = at(l.d, l.x, 0),
      up = popped(foot[1]) * (l.born ? spring(clamp((play.r.t - l.born) * 2.6 - z * 0.03, 0, 1)) : 1);
    if (up <= 0) return;
    const wide = k * lerp(0.36, 0.85, C.night) * up,
      s = k * 1.16 * up;
    x.globalAlpha = z < -0.8 ? clamp((z + 2.2) / 1.4, 0, 1) : l.born ? haze(z, 23, 15) : haze(z, 30, 22);
    x.drawImage(pool, foot[0] - wide, foot[1] - wide * 0.3, wide * 2, wide * 0.6);
    x.drawImage(bulb, px - s / 2, py - s / 2, s, s);
    x.globalAlpha = 1;
  }

  /* ---- gifts: a battery, a spring, a jetpack ---- */
  const TINT: Record<Gift, Colour> = { battery: [46, 204, 113], spring: [168, 98, 255], jet: [32, 164, 255] },
    CREAM: Colour = [255, 246, 222],
    INK: Colour = [16, 24, 58];
  function coil(top: number, foot: number, w: number, turns: number, colour: Colour, thick: number) {
    const step = (foot - top) / turns;
    for (const [side, tint] of [
      [1, mix(colour, INK, 0.45)],
      [-1, colour],
    ] as const) {
      pen(css(tint), thick);
      x.beginPath();
      for (let i = 0; i < turns; i++) {
        const y = top + step * (i + (side > 0 ? 0.5 : 0));
        x.moveTo(-side * -w, y);
        x.quadraticCurveTo(0, y + step * 0.25 + thick * 0.8 * -side, -w * side, y + step * 0.5);
      }
      x.stroke();
    }
  }
  const bolt = (cx: number, cy: number, s: number, colour: string) => {
    x.fillStyle = colour;
    x.beginPath();
    for (const [a, b] of [
      [0.2, -1],
      [-0.55, 0.14],
      [-0.06, 0.14],
      [-0.2, 1],
      [0.55, -0.2],
      [0.06, -0.2],
    ] as const)
      x.lineTo(cx + a * s, cy + b * s);
    x.closePath();
    x.fill();
  };
  const block = (left: number, top: number, w: number, h: number, r: number, colour: string) => {
    x.fillStyle = colour;
    x.beginPath();
    x.roundRect(left, top, w, h, r);
    x.fill();
  };
  function tank(cx: number, cy: number, s: number) {
    block(cx - 0.05 * s, cy - 0.09 * s, 0.1 * s, 0.09 * s, 0.02 * s, css([70, 78, 108]));
    block(cx - 0.085 * s, cy - 0.46 * s, 0.17 * s, 0.39 * s, 0.08 * s, css([232, 240, 252]));
    block(cx - 0.085 * s, cy - 0.3 * s, 0.17 * s, 0.09 * s, 0, css(TINT.jet));
    x.fillStyle = css(ORANGE);
    x.beginPath();
    x.arc(cx, cy - 0.385 * s, 0.085 * s, Math.PI, 0);
    x.fill();
    block(cx + 0.025 * s, cy - 0.4 * s, 0.03 * s, 0.28 * s, 0.015 * s, css(INK, 0.16));
  }
  const flame = (cx: number, cy: number, w: number, h: number) => {
    const g = x.createLinearGradient(0, cy, 0, cy + h);
    g.addColorStop(0, "#fffbe0");
    g.addColorStop(0.3, "#ffd257");
    g.addColorStop(0.7, css([255, 112, 30], 0.85));
    g.addColorStop(1, css([255, 70, 20], 0));
    x.fillStyle = g;
    x.beginPath();
    x.moveTo(cx - w, cy);
    x.quadraticCurveTo(cx - w * 1.15, cy + h * 0.45, cx, cy + h);
    x.quadraticCurveTo(cx + w * 1.15, cy + h * 0.45, cx + w, cy);
    x.fill();
  };
  /** The sign of a gift around (0, 0), one unit high. */
  function emblem(kind: Gift) {
    if (kind === "battery") {
      block(-0.09, -0.46, 0.18, 0.12, 0.03, css([226, 232, 246]));
      block(-0.24, -0.38, 0.48, 0.82, 0.1, css([30, 40, 78]));
      block(-0.19, -0.33, 0.38, 0.72, 0.06, css(TINT.battery));
      bolt(0, 0.03, 0.27, "#fff");
    } else if (kind === "spring") {
      coil(-0.32, 0.34, 0.24, 3, CREAM, 0.11);
      for (const y of [-0.42, 0.32]) block(-0.33, y, 0.66, 0.12, 0.05, css(INK));
    } else {
      flame(-0.17, 0.2, 0.08, 0.34);
      flame(0.17, 0.2, 0.08, 0.34);
      tank(-0.17, 0.24, 1.45);
      tank(0.17, 0.24, 1.45);
      block(-0.1, -0.14, 0.2, 0.08, 0.02, css(INK));
    }
  }
  function present(q: Find<Gift>) {
    const [px, py, k, z] = at(q.d, q.x, q.y + 0.12 + (CALM ? 0 : Math.sin(clock * 3) * 0.06)),
      foot = at(q.d, q.x, 0),
      c = TINT[q.kind],
      up = popped(foot[1]) * haze(z, 44, 37);
    if (z < -2 || up <= 0) return;
    const r = 0.58 * k * up;
    x.globalAlpha = z < -0.5 ? clamp((z + 2) / 1.5, 0, 1) : 1;
    /* a ring of light on the road and a soft beam, so it can be told from far away */
    x.save();
    x.translate(foot[0], foot[1]);
    x.scale(1, 0.26);
    glow(0, 0, r * 1.9, c, 0.75);
    x.restore();
    x.fillStyle = upright(py - r * 4.4, foot[1], [0, css(c, 0)], [1, css(c, 0.34)]);
    x.beginPath();
    x.moveTo(foot[0] - r * 0.7, foot[1]);
    x.lineTo(px - r * 0.95, py - r * 4.4);
    x.lineTo(px + r * 0.95, py - r * 4.4);
    x.lineTo(foot[0] + r * 0.7, foot[1]);
    x.fill();
    glow(px, py, r * 2, c, lerp(0.5, 0.75, C.night));
    const g = x.createRadialGradient(px - r * 0.3, py - r * 0.4, r * 0.1, px, py, r);
    g.addColorStop(0, tone(c, WHITE, 0.55));
    g.addColorStop(0.6, css(c));
    g.addColorStop(1, css(mix(c, INK, 0.35)));
    disc(px, py, r, g);
    pen("#fff", Math.max(1.5, r * 0.1));
    x.beginPath();
    x.arc(px, py, r, 0, TAU);
    x.stroke();
    x.save();
    x.translate(px, py);
    if (!CALM) x.rotate(Math.sin(clock * 2.2) * 0.16);
    x.scale(r * 1.42, r * 1.42);
    emblem(q.kind);
    x.restore();
    x.globalAlpha = 1;
  }

  /** Something rare: it floats above a ring of warm light, without a ball around it, so it is no booster. */
  function treasure(q: Find<Gear>) {
    const [px, py, k, z] = at(q.d, q.x, q.y + 0.15 + (CALM ? 0 : Math.sin(clock * 2.6) * 0.07)),
      foot = at(q.d, q.x, 0),
      s = k * popped(foot[1]) * haze(z, 60, 50);
    if (z < -2 || s <= 0) return;
    x.globalAlpha = z < -0.5 ? clamp((z + 2) / 1.5, 0, 1) : 1;
    x.save();
    x.translate(foot[0], foot[1]);
    x.scale(1, 0.26);
    glow(0, 0, s, [255, 206, 96], 0.8);
    x.restore();
    glow(px, py, s * 0.95, [255, 222, 130], lerp(0.75, 0.9, C.night));
    x.save();
    x.translate(px, py);
    x.scale(s * 1.5, s * 1.5);
    dress(q.kind, 1, true);
    x.restore();
    x.globalAlpha = 1;
  }
  /** The colours of paint and balloons. */
  const BOW: readonly Colour[] = [
    [255, 90, 95],
    [255, 161, 61],
    [255, 217, 61],
    [62, 207, 142],
    [77, 141, 255],
    [160, 107, 255],
  ];
  function balloon(cx: number, cy: number, r: number, colour: Colour, tx: number, ty: number) {
    pen(css(mix(INK, WHITE, 0.75), 0.9), 0.012);
    x.beginPath();
    x.moveTo(tx, ty);
    x.quadraticCurveTo(lerp(tx, cx, 0.2), lerp(ty, cy, 0.6), cx, cy + r * 1.15);
    x.stroke();
    x.fillStyle = css(mix(colour, INK, 0.12));
    x.beginPath();
    x.moveTo(cx - r * 0.18, cy + r * 1.28);
    x.lineTo(cx, cy + r);
    x.lineTo(cx + r * 0.18, cy + r * 1.28);
    x.fill();
    x.fillStyle = css(colour);
    x.beginPath();
    x.ellipse(cx, cy, r * 0.88, r * 1.08, 0, 0, TAU);
    x.fill();
    x.fillStyle = css(WHITE, 0.55);
    x.beginPath();
    x.ellipse(cx - r * 0.32, cy - r * 0.45, r * 0.16, r * 0.26, 0.5, 0, TAU);
    x.fill();
  }
  /** An umbrella with its handle at (0, 0). `open` 0 is a slim stick, 1 a wide roof. */
  function roof(open: number) {
    const w = lerp(0.075, 0.6, open),
      h = lerp(0.5, 0.3, open),
      low = -0.62;
    stroke(0.032, "#6b4a2e", 0, 0.02, 0, low - h - 0.06);
    pen("#6b4a2e", 0.036);
    x.beginPath();
    x.arc(-0.055, 0.02, 0.055, 0, Math.PI);
    x.stroke();
    x.save();
    x.beginPath();
    x.moveTo(-w, low);
    x.bezierCurveTo(-w, low - h * 0.8, -w * 0.45, low - h, 0, low - h);
    x.bezierCurveTo(w * 0.45, low - h, w, low - h * 0.8, w, low);
    for (let i = 3; i > -3; i--) x.quadraticCurveTo((w * (i - 0.5)) / 3, low - 0.09 * open, (w * (i - 1)) / 3, low);
    x.fillStyle = "#e8445a";
    x.fill();
    x.clip();
    x.fillStyle = "#fff3e4";
    for (const i of [-2, 1]) {
      x.beginPath();
      x.moveTo((w * i) / 3, low + 0.02);
      x.lineTo((w * (i + 1)) / 3, low + 0.02);
      x.lineTo(0, low - h);
      x.fill();
    }
    x.fillStyle = css(WHITE, 0.16);
    x.beginPath();
    x.ellipse(-w * 0.45, low - h * 0.55, w * 0.22, h * 0.3, 0.5, 0, TAU);
    x.fill();
    x.restore();
  }
  /** The pocket watch around (0, 0). `left` 1…0 is what remains of it. */
  function dial(left: number) {
    pen("#b57a12", 0.05);
    x.beginPath();
    x.arc(0, -0.36, 0.06, 0, TAU);
    x.stroke();
    block(-0.04, -0.32, 0.08, 0.07, 0.02, "#e0a52a");
    disc(0, 0, 0.27, "#e0a52a");
    disc(0, 0, 0.225, "#fffaf0");
    x.fillStyle = css(ORANGE, 0.85);
    x.beginPath();
    x.moveTo(0, 0);
    x.arc(0, 0, 0.205, -Math.PI / 2, -Math.PI / 2 + TAU * left);
    x.fill();
    for (let i = 0; i < 4; i++) disc(Math.cos((i * Math.PI) / 2) * 0.17, Math.sin((i * Math.PI) / 2) * 0.17, 0.017, "#2a2f45");
    const a = TAU * left - Math.PI / 2;
    stroke(0.034, "#2a2f45", 0, 0, Math.cos(a) * 0.17, Math.sin(a) * 0.17);
    disc(0, 0, 0.03, "#2a2f45");
  }
  /** Three brass pipes from one foot at (0, 0); each sound costs one. */
  function pipes(n: number) {
    for (let i = n; i--; ) {
      const h = 0.44 - i * 0.05;
      x.save();
      x.rotate(-0.25 + i * 0.42);
      x.fillStyle = "#e9b13a";
      x.beginPath();
      x.moveTo(-0.022, 0);
      x.lineTo(-0.03, -h * 0.7);
      x.quadraticCurveTo(-0.045, -h * 0.9, -0.115, -h);
      x.lineTo(0.115, -h);
      x.quadraticCurveTo(0.045, -h * 0.9, 0.03, -h * 0.7);
      x.lineTo(0.022, 0);
      x.fill();
      x.fillStyle = "#7a4d10";
      x.beginPath();
      x.ellipse(0, -h, 0.115, 0.036, 0, 0, TAU);
      x.fill();
      pen("#ffdf8e", 0.016);
      x.beginPath();
      x.moveTo(-0.004, -0.04);
      x.lineTo(-0.008, -h * 0.68);
      x.stroke();
      x.restore();
    }
    disc(0, 0.02, 0.07, "#c23b3b");
  }
  /** A ball of snow with its foot at (0, 0). It rolls away from us, and what it took along sticks to it. */
  function snowball(r: number, took: number, roll: number) {
    const c = frost(),
      low = mix(c, C.earth, 0.3),
      g = x.createRadialGradient(-r * 0.35, -r * 1.45, r * 0.1, 0, -r, r * 1.05);
    g.addColorStop(0, css(mix(c, WHITE, 0.6)));
    g.addColorStop(0.6, css(c));
    g.addColorStop(1, css(low));
    disc(0, -r, r, g);
    x.fillStyle = css(low, 0.75);
    for (let i = 0; i < 11; i++) {
      const a = (hash(i, 301) * TAU + roll) % TAU,
        up = Math.sin(a),
        s = r * lerp(0.06, 0.13, hash(i, 302)),
        lat = (hash(i, 303) * 1.6 - 0.8) * Math.abs(up);
      if (up < 0.1) continue;
      x.beginPath();
      x.ellipse(lat * r, -r + Math.cos(a) * r * 0.94, s * 1.6, s * up, 0, 0, TAU);
      x.fill();
    }
    for (let i = 0; i < Math.min(took, 7); i++) {
      const a = (i * 2.4 + roll) % TAU,
        up = Math.sin(a);
      if (up < 0.3) continue;
      x.save();
      x.translate((hash(i, 304) - 0.5) * r * 1.5 * up, -r + Math.cos(a) * r * 0.95);
      x.scale(0.62, 0.62 * up);
      x.rotate(hash(i, 305) * 2.4 - 1.2);
      if (i % 3) board(-0.44, -0.12, 0.88, 0.25, tone(WHITE, [220, 227, 248], C.night), css(ORANGE));
      else board(-0.44, -0.12, 0.88, 0.25, tone([255, 196, 38], [255, 206, 84], C.night), "#27272e");
      x.restore();
    }
  }
  /** What the robot wears, around the middle of its ball (radius 0.3). `fz` 1 is the front, -1 the back; `alone` lies on the road. */
  function dress(kind: Gear, fz: number, alone = false) {
    const run = mode === "run";
    if (kind === "cap") {
      if (alone) x.translate(0, 0.27);
      x.fillStyle = "#2f63d6";
      x.beginPath();
      x.ellipse(0, -0.17, 0.25, 0.235, 0, Math.PI, TAU);
      x.fill();
      pen("#5b87ea", 0.016);
      x.beginPath();
      for (const q of [-0.13, 0, 0.13]) {
        x.moveTo(q * 1.25, -0.2);
        x.quadraticCurveTo(q * 1.1, -0.34, q * 0.35, -0.395);
      }
      x.stroke();
      block(-0.275, -0.235, 0.55, 0.095, 0.045, "#f4f1e6");
      disc(0, -0.425, 0.066, "#f4f1e6");
    } else if (kind === "helmet") {
      if (alone) x.translate(0, 0.27);
      x.fillStyle = "#ffc62e";
      x.beginPath();
      x.ellipse(0, -0.17, 0.285, 0.27, 0, Math.PI, TAU);
      x.fill();
      block(-0.055, -0.465, 0.11, 0.3, 0.05, "#ffe07a");
      pen("#d99200", 0.018);
      x.beginPath();
      for (const q of [-1, 1]) {
        x.moveTo(q * 0.17, -0.2);
        x.quadraticCurveTo(q * 0.17, -0.33, q * 0.115, -0.395);
      }
      x.stroke();
      block(-0.34, -0.215, 0.68, 0.075, 0.037, "#f0a800");
    } else if (kind === "balloons") {
      for (const [cx, cy, c] of [
        [-0.17, -0.1, 4],
        [0.18, -0.12, 0],
        [0, -0.24, 2],
      ] as const)
        balloon(cx, cy, 0.17, nth(BOW, c), 0, 0.36);
    } else if (kind === "paint") {
      block(-0.22, -0.1, 0.44, 0.44, 0.05, "#eef2fb");
      block(-0.22, 0.2, 0.44, 0.05, 0, "#c3cde4");
      pen("#8b97b8", 0.025);
      x.beginPath();
      x.arc(0, -0.08, 0.22, Math.PI, TAU);
      x.stroke();
      BOW.forEach((c, i) => block(-0.22 + i * 0.0734, -0.14, 0.075, nth([0.2, 0.32, 0.15, 0.27, 0.36, 0.18], i), 0.03, css(c)));
    } else if (kind === "goggles") {
      if (alone) x.translate(0, 0.2);
      const front = Math.max(0, fz);
      if (!alone) {
        pen("#5a3a26", 0.055);
        x.beginPath();
        x.ellipse(0, -0.17, 0.247, 0.05, 0, Math.PI * 1.02, Math.PI * 1.98);
        x.stroke();
      }
      if (!alone && fz < 0) block(-0.045 * -fz, -0.255, 0.09 * -fz, 0.07, 0.02, "#e2b04a");
      if (front > 0.05)
        for (const q of [-1, 1]) {
          x.save();
          x.translate(q * 0.092 * front, -0.21);
          x.scale(front, 1);
          disc(0, 0, 0.09, "#8a5a34");
          disc(0, 0, 0.066, "#bfe6ff");
          x.fillStyle = "#ffffff";
          x.beginPath();
          x.ellipse(-0.02, -0.022, 0.024, 0.014, -0.6, 0, TAU);
          x.fill();
          x.restore();
        }
    } else if (kind === "crown") {
      if (alone) x.translate(0, 0.3);
      x.fillStyle = "#f5b92e";
      x.beginPath();
      for (const [a, b] of [
        [-0.2, -0.2],
        [-0.245, -0.43],
        [-0.115, -0.33],
        [0, -0.48],
        [0.115, -0.33],
        [0.245, -0.43],
        [0.2, -0.2],
      ] as const)
        x.lineTo(a, b);
      x.quadraticCurveTo(0, -0.15, -0.2, -0.2);
      x.fill();
      for (const [a, b] of [
        [-0.245, -0.44],
        [0, -0.49],
        [0.245, -0.44],
      ] as const)
        disc(a, b, 0.027, "#ffe08a");
      for (const a of [-0.1, 0, 0.1]) disc(a, -0.235, 0.022, a ? "#3b82f6" : "#e8445a");
    } else if (kind === "propeller") {
      if (alone) x.translate(0, 0.06);
      const spin = CALM ? 1 : Math.abs(Math.cos(clock * (run ? 17 : 2.2)));
      if (alone) block(-0.02, -0.02, 0.04, 0.2, 0.02, "#5b6484");
      for (const [q, colour] of [
        [-1, "#ef4444"],
        [1, "#2f9e6b"],
      ] as const) {
        x.fillStyle = colour;
        x.beginPath();
        x.ellipse(q * 0.13 * spin, -0.03, 0.13 * spin + 0.012, 0.034, q * 0.1, 0, TAU);
        x.fill();
      }
      if (run && !CALM) {
        x.fillStyle = css(WHITE, 0.22);
        x.beginPath();
        x.ellipse(0, -0.03, 0.27, 0.045, 0, 0, TAU);
        x.fill();
      }
      disc(0, -0.035, 0.036, "#ffd45e");
    } else if (kind === "watch") {
      x.scale(1.15, 1.15);
      x.translate(0, 0.06);
      dial(1);
    } else if (kind === "umbrella") {
      x.rotate(0.3);
      x.scale(0.8, 0.8);
      x.translate(0, 0.56);
      roof(1);
    } else if (kind === "snow") {
      x.translate(0, 0.32);
      snowball(0.31, 0, clock * 1.5);
    } else if (kind === "horn") {
      x.scale(1.2, 1.2);
      x.translate(-0.05, 0.24);
      pipes(3);
    } else if (kind === "hat") {
      if (alone) x.translate(0, 0.42);
      else x.rotate(-0.07);
      x.fillStyle = "#2b2350";
      x.beginPath();
      x.moveTo(-0.2, -0.25);
      x.lineTo(-0.235, -0.66);
      x.quadraticCurveTo(0, -0.72, 0.235, -0.66);
      x.lineTo(0.2, -0.25);
      x.fill();
      x.fillStyle = "#3c3170";
      x.beginPath();
      x.ellipse(0, -0.665, 0.235, 0.05, 0, 0, TAU);
      x.fill();
      x.fillStyle = "#ffc94a";
      x.beginPath();
      x.moveTo(-0.203, -0.27);
      x.lineTo(-0.21, -0.36);
      x.quadraticCurveTo(0, -0.32, 0.21, -0.36);
      x.lineTo(0.203, -0.27);
      x.quadraticCurveTo(0, -0.22, -0.203, -0.27);
      x.fill();
      x.fillStyle = "#2b2350";
      x.beginPath();
      x.ellipse(0, -0.245, 0.37, 0.07, 0, 0, TAU);
      x.fill();
      x.fillStyle = "#ffe08a";
      x.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI) / 5 - Math.PI / 2,
          q = i % 2 ? 0.036 : 0.085;
        x.lineTo(Math.cos(a) * q, -0.5 + Math.sin(a) * q);
      }
      x.fill();
    }
  }

  /* ---- robot ---- */
  const stroke = (width: number, colour: string, ax: number, ay: number, bx: number, by: number) => {
    pen(colour, width);
    x.beginPath();
    x.moveTo(ax, ay);
    x.lineTo(bx, by);
    x.stroke();
  };
  function eye(cx: number, cy: number, mood: Mood) {
    const c = css([255, 122, 34]);
    if (mood === "dizzy") {
      stroke(0.024, c, cx - 0.03, cy - 0.034, cx + 0.03, cy + 0.034);
      return stroke(0.024, c, cx - 0.03, cy + 0.034, cx + 0.03, cy - 0.034);
    }
    if (mood === "blink") return stroke(0.024, c, cx - 0.03, cy + 0.005, cx + 0.03, cy + 0.005);
    if (mood === "happy") {
      pen(c, 0.028);
      x.beginPath();
      x.arc(cx, cy + 0.022, 0.034, Math.PI * 1.08, Math.PI * 1.92);
      return x.stroke();
    }
    const big = mood === "wide" ? 1.3 : 1;
    x.fillStyle = c;
    x.beginPath();
    x.ellipse(cx, cy, 0.032 * big, 0.045 * big, 0, 0, TAU);
    x.fill();
    disc(cx - 0.009, cy - 0.016, 0.0105, "#ffe3c7");
  }
  /** The robot with its wheel at (px, py), `k` pixels tall. `face` 0 shows its back, 1 its face. The quiet page has no night. */
  function robot(px: number, py: number, k: number, n: number) {
    const over = mode === "over",
      air = play.r.air && !over,
      sit = feel.sit,
      duck = feel.duck;
    const grey = (day: Colour, night: Colour) => tone(day, night, n);
    /* Arms and antenna have a light rim and a dark core at night, so they stand out on a road of any brightness. */
    const rim = grey([39, 39, 44], [150, 160, 196]),
      core = grey([39, 39, 44], [74, 84, 122]),
      metal = grey([98, 98, 110], [150, 160, 196]),
      tyre = grey([44, 44, 50], [20, 25, 47]);
    const happy = party(),
      spun = feel.coil;
    const turn = (1 - clamp(feel.face, 0, 1)) * Math.PI * feel.turn,
      fx = Math.sin(turn),
      fz = Math.cos(turn);
    x.save();
    x.translate(px, py);
    x.rotate(feel.lean);
    x.scale(k, k);
    /*
     * The wheel from behind. Its lugs come up from the road and go over the top, close together at both edges, as on a
     * real one. One of them is orange, so the eye can follow a whole turn. Sitting, it lies to the side; a spring takes its place.
     */
    x.save();
    x.translate(0, -0.17 - (air ? 0.035 : 0));
    x.scale(1 - spun, 1 - spun);
    if (sit) {
      x.translate(0.3 * sit, 0.02 * sit);
      x.rotate(1.15 * sit);
    }
    x.beginPath();
    x.roundRect(-0.092, -0.17, 0.184, 0.34, 0.085);
    x.fillStyle = tyre;
    x.fill();
    x.save();
    x.clip();
    const lug = grey([140, 140, 154], [136, 149, 192]),
      wet = play.r.paint > 0;
    for (let i = 0; i < LUGS; i++) {
      const a = lugAngle(i, feel.wheel),
        y = (q: number) => 0.172 * Math.cos(clamp(a + q, 0, Math.PI));
      if (a > Math.PI + 0.3) continue;
      x.fillStyle = wet ? css(nth(BOW, i % 6)) : i ? lug : css([255, 122, 34]);
      x.beginPath();
      x.moveTo(-0.1, y(-0.3));
      x.lineTo(0, y(0));
      x.lineTo(0.1, y(-0.3));
      x.lineTo(0.1, y(0.02));
      x.lineTo(0, y(0.32));
      x.lineTo(-0.1, y(0.02));
      x.closePath();
      x.fill();
    }
    x.restore();
    for (const s of [-1, 1]) {
      disc(s * 0.115, 0, 0.04, metal);
      disc(s * 0.115, 0, 0.017, css(ORANGE));
    }
    x.restore();
    const by = -0.62 + feel.sus + duck * 0.27 + sit * 0.31,
      sq = 1 - duck * 0.13 - sit * 0.05,
      wide = 1 + duck * 0.09 + sit * 0.04;
    if (!sit && spun < 0.5) for (const s of [-1, 1]) stroke(0.036, metal, s * 0.115, -0.17, s * 0.135, by + 0.24);
    if (spun > 0.02) {
      const long = air ? clamp(play.r.vy * 0.016, -0.02, 0.2) : 0,
        foot = lerp(by + 0.3, long - 0.04, spun);
      block(-0.2 * spun, foot - 0.03, 0.4 * spun, 0.075, 0.035, rim);
      block(-0.17 * spun, foot - 0.015, 0.34 * spun, 0.045, 0.02, css(mix(TINT.spring, WHITE, 0.3)));
      coil(by + 0.24, foot - 0.03, 0.15 * spun, 4, mix(TINT.spring, WHITE, lerp(0.1, 0.35, n)), 0.05);
    }
    const lean = feel.ant,
      tall = 0.24 * (1 - duck * 0.78),
      tipX = Math.sin(lean) * 0.27,
      root = by - 0.27 * sq,
      tipY = root - Math.cos(lean) * tall;
    x.lineCap = "round";
    x.beginPath();
    x.moveTo(0, root);
    x.quadraticCurveTo(0, root - tall * 0.55, tipX, tipY);
    x.strokeStyle = rim;
    x.lineWidth = 0.042;
    x.stroke();
    x.strokeStyle = core;
    x.lineWidth = 0.018;
    x.stroke();
    glow(tipX, tipY, 0.3 + feel.flash * 0.25, [255, 130, 40], 0.35 + 0.35 * n + feel.flash * 0.3);
    disc(tipX, tipY, 0.066 + feel.flash * 0.014, css(mix(ORANGE, [255, 190, 90], feel.flash * 0.7)));
    disc(tipX - 0.02, tipY - 0.022, 0.018, "#ffd9b8");
    if (wear === "propeller") {
      x.save();
      x.translate(tipX, tipY - 0.05);
      x.rotate(lean * 0.6);
      dress("propeller", fz);
      x.restore();
    }
    if (!over && play.r.umbrella) {
      const end = play.r.umbrella < 1.26 && !CALM ? Math.sin(clock * 34) * 0.09 : 0;
      x.save();
      x.translate(0.12 * (1 - feel.open), by + 0.08);
      x.rotate(lerp(0.3, feel.ant * 0.25, feel.open) + end);
      x.scale(0.94, 0.94);
      roof(feel.open);
      x.restore();
    }
    if (!over && play.r.horn) {
      const s = 1 + feel.honk * 0.35;
      x.save();
      x.translate(0.24, by - 0.12);
      x.rotate(0.45);
      x.scale(s, s);
      pipes(play.r.horn);
      x.restore();
    }
    /* The balloons are tied to its back. One is already lifting it while it soars. */
    const tied = over ? 0 : play.r.balloons + (play.r.float ? 1 : 0);
    for (let i = 0; i < tied; i++) {
      const s = nth([-1, 1, 0], i),
        sway = CALM ? 0 : Math.sin(clock * 2.6 + i * 2) * 0.03;
      balloon(
        s * 0.36 + lean * 0.1 + sway,
        by - nth([0.6, 0.66, 0.86], i) + (air ? -0.05 : 0),
        0.15,
        nth(BOW, nth([4, 0, 2], i)),
        s * 0.1,
        by - 0.12,
      );
    }
    /* arms at the sides of the ball: behind it from the back, before it from the front */
    const arm = (s: number, a: number) => {
      const sx = s * 0.265 * wide,
        ex = sx + Math.sin(a) * 0.2 * s,
        ey = by + 0.07 + Math.cos(a) * 0.2;
      stroke(0.072, rim, sx, by + 0.06, ex, ey);
      stroke(0.042, core, sx, by + 0.06, ex, ey);
      disc(ex, ey, 0.052, rim);
      disc(ex, ey, 0.037, metal);
    };
    if (fz < 0.7) {
      arm(-1, 0.42 + feel.arm + feel.lean * 0.6);
      arm(1, 0.42 + feel.arm - feel.lean * 0.6);
    }
    x.save();
    x.translate(0, by);
    x.scale(wide, sq);
    const g = x.createRadialGradient(-0.11, -0.14, 0.02, 0, 0, 0.34);
    g.addColorStop(0, grey([92, 92, 104], [128, 142, 186]));
    g.addColorStop(0.5, grey([44, 44, 50], [70, 81, 116]));
    g.addColorStop(1, grey([20, 20, 24], [34, 41, 66]));
    disc(0, 0, 0.3, g);
    x.save();
    x.beginPath();
    x.arc(0, 0, 0.3, 0, TAU);
    x.clip();
    x.fillStyle = css([0, 0, 0], 0.22);
    x.beginPath();
    x.ellipse(0, 0.115, 0.31, 0.06, 0, 0, Math.PI);
    x.lineTo(-0.31, 0.4);
    x.lineTo(0.31, 0.4);
    x.lineTo(0.31, 0.115);
    x.fill();
    x.strokeStyle = css(ORANGE);
    x.lineWidth = 0.028;
    x.beginPath();
    x.ellipse(0, 0.105, 0.3, 0.06, 0, 0, Math.PI);
    x.stroke();
    if (fz < 0.98) {
      x.save();
      x.translate(-fx * 0.27, -0.045);
      x.scale(Math.max(0, -fz), 1);
      x.fillStyle = grey([64, 64, 73], [92, 104, 146]);
      x.beginPath();
      x.roundRect(-0.15, -0.1, 0.3, 0.17, 0.05);
      x.fill();
      x.strokeStyle = grey([20, 20, 24], [40, 48, 78]);
      x.lineWidth = 0.02;
      x.lineCap = "round";
      x.beginPath();
      for (const y of [-0.06, -0.015, 0.03]) {
        x.moveTo(-0.1, y);
        x.lineTo(0.04, y);
      }
      x.stroke();
      disc(0.098, -0.015, 0.02, css(mix([255, 138, 40], [255, 226, 160], feel.flash)));
      if (feel.volt > 0.02) {
        /* The battery sits in the hatch and shows what is left of it. */
        const s = feel.volt,
          left = share();
        x.scale(s, s);
        block(-0.17, -0.12, 0.34, 0.22, 0.05, css([20, 28, 60]));
        block(0.17, -0.06, 0.035, 0.1, 0.012, css([226, 232, 246]));
        block(-0.145, -0.095, Math.max(0.03, 0.29 * left), 0.17, 0.03, css(TINT.battery));
        bolt(0, -0.01, 0.075, "#fff");
      } else if (feel.time > 0.02) {
        x.scale(feel.time * 0.72, feel.time * 0.72);
        x.translate(0, 0.03);
        dial(play.r.watch / LONG.watch);
      }
      x.restore();
    }
    if (fz > 0.02) {
      x.save();
      x.translate(fx * 0.25, -0.055);
      x.scale(fz, 1);
      x.fillStyle = "#08080c";
      x.beginPath();
      x.roundRect(-0.2, -0.105, 0.4, 0.21, 0.1);
      x.fill();
      x.strokeStyle = tone([110, 110, 124], [160, 172, 210], n, 0.75);
      x.lineWidth = 0.013;
      x.stroke();
      const look: Mood = happy ? "happy" : over ? "dizzy" : clock < feel.until ? mood : blinks() ? "blink" : "";
      glow(0, 0, 0.17, [255, 120, 30], 0.3);
      eye(-0.083, 0, look);
      eye(0.083, 0, look);
      x.fillStyle = css(WHITE, 0.09);
      x.beginPath();
      x.ellipse(-0.03, -0.082 + 0.055, 0.14, 0.03, 0, 0, TAU);
      x.fill();
      x.restore();
    }
    x.restore();
    pen(tone(WHITE, C.sun, 0.4, lerp(0.5, 0.75, n)), 0.02);
    x.beginPath();
    x.arc(0, 0, 0.268, Math.PI * 1.12, Math.PI * 1.44);
    x.stroke();
    if (play.r.hat && !over) dress("hat", fz);
    else if (play.r.helmet) dress("helmet", fz);
    else if (wear && wear !== "propeller") dress(wear, fz);
    x.restore();
    if (feel.jet > 0.02) {
      const s = feel.jet,
        burn = play.r.boost;
      for (const q of [-1, 1]) {
        const cx = q * 0.13;
        if (burn) {
          glow(cx, by + 0.42, 0.3, [255, 140, 40], 0.5 * s);
          flame(cx, by + 0.2, 0.06 * s, s * lerp(0.3, 0.52, CALM ? 0.5 : noise(clock * 22 + q * 9, 5)));
        }
        x.save();
        x.translate(cx, by + 0.23);
        x.scale(s, s);
        tank(0, 0, 1.02);
        x.restore();
      }
      block(-0.07, by - 0.06, 0.14, 0.05, 0.02, css(mix(INK, WHITE, 0.2)));
    }
    if (happy) {
      const a = 0.42 + feel.arm,
        hx = 0.265 * wide + Math.sin(a) * 0.2,
        hy = by + 0.07 + Math.cos(a) * 0.2;
      x.save();
      x.translate(hx, hy);
      x.rotate(0.35 + (CALM ? 0 : 0.22 * Math.sin(clock * 5.5)));
      block(-0.014, -0.56, 0.028, 0.62, 0.014, rim);
      x.translate(0.01, -0.55);
      cloth(0, 0, 0.36, 0.2, "#ffd45e");
      x.restore();
    }
    if (fz >= 0.7) {
      arm(-1, 0.42 + feel.arm);
      arm(1, 0.42 + feel.arm);
    }
    if (feel.volt > 0.02) shell(by, feel.volt, TINT.battery);
    else if (play.r.safe > 0 && !over) shell(by, clamp(play.r.safe * 4, 0, 1), [255, 206, 84]);
    if (over && !CALM && !happy && sit > 0.8)
      for (let i = 0; i < 3; i++) {
        const a = clock * 3 + (i * TAU) / 3,
          qx = Math.cos(a) * 0.38,
          qy = by - 0.42 + Math.sin(a) * 0.09,
          s = 0.055 * (1 + 0.3 * Math.sin(a));
        x.fillStyle = "#ffb52e";
        x.beginPath();
        for (let j = 0; j < 8; j++) {
          const q = j % 2 ? s * 0.45 : s * 1.2,
            b = (j * Math.PI) / 4;
          x.lineTo(qx + Math.cos(b) * q, qy + Math.sin(b) * q);
        }
        x.closePath();
        x.fill();
      }
    x.restore();
  }
  /** How much of a gift is left, 1…0. */
  const share = () => {
    const b = play.r.boost;
    return b ? clamp((b.to - play.r.d) / (b.to - b.from), 0, 1) : 0;
  };
  /** The battery wraps the robot in a shell of light with small flashes on it. Near the end it flickers. */
  function shell(by: number, s: number, colour: Colour) {
    const b = play.r.boost,
      thin = b && b.warned && !CALM && (clock * 7) % 1 < 0.5 ? 0.35 : 1,
      c = mix(colour, CREAM, 0.35);
    const g = x.createRadialGradient(0, by + 0.05, 0.3, 0, by + 0.05, 0.68);
    g.addColorStop(0, css(c, 0));
    g.addColorStop(0.8, css(c, 0.16 * s * thin));
    g.addColorStop(1, css(c, 0.5 * s * thin));
    disc(0, by + 0.05, 0.68 * s, g);
    pen(css(mix(c, WHITE, 0.4), 0.85 * s * thin), 0.022);
    x.beginPath();
    x.arc(0, by + 0.05, 0.68 * s, 0, TAU);
    x.stroke();
    const beat = CALM ? 3 : Math.floor(clock * 13);
    pen(css(mix(c, WHITE, 0.75), 0.95 * s * thin), 0.022);
    x.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = hash(beat, 201 + i) * TAU;
      for (let j = 0; j < 4; j++) {
        const q = a + j * 0.2,
          r = 0.68 + (hash(beat + j, 211 + i) - 0.5) * 0.2;
        x[j ? "lineTo" : "moveTo"](Math.cos(q) * r, by + 0.05 + Math.sin(q) * r);
      }
    }
    x.stroke();
  }
  const blinks = () => (clock + 0.4) % 4.3 < 0.13;
  /** On the road: shadow, light cone at night, and the way from the quiet page to its place. */
  function rider(rd: number, rx: number, high: number) {
    let ry = high;
    const r = play.r,
      [px, py, k] = at(rd, rx, 0),
      come = ease(clamp(grow / 0.62, 0, 1)),
      sunk = r.hit === "gap" && mode === "over";
    const kk = lerp(SMALL, k * BODY, come),
      hop = CALM || come >= 1 ? 0 : Math.sin(come * Math.PI) * cam.h * 0.05;
    /* On the snowball it stands a little in the snow; a jump leaves the ball on the road. */
    const ball = feel.ball * come;
    ry += ball * 1.8;
    if (party() && !CALM && !sunk) ry += Math.abs(Math.sin((clock - result.party) * 5.07)) * 0.34;
    const bx = lerp(cam.w / 2, px, come),
      by = lerp(cam.h - FOOT, py, come);
    x.save();
    if (sunk) {
      /* The near edge of the gap hides what is below it. */
      const hole = play.gaps.find((g) => rd > g.a && rd < g.b);
      if (hole) {
        x.beginPath();
        x.rect(0, 0, cam.w, at(hole.a, rx, 0)[1]);
        x.clip();
      }
    } else {
      const near = clamp(1 - ry * 0.45, 0.35, 1) * come;
      x.save();
      x.translate(bx, py + 1);
      x.scale(1, 0.24);
      glow(0, 0, kk * (0.56 + ball) * (0.6 + near * 0.4), [8, 12, 32], 0.55 * near);
      x.restore();
      if (feel.time > 0.02) ticks(bx, py, kk);
      if (ball > 0.03) {
        x.save();
        x.translate(bx, py);
        x.scale(kk, kk);
        snowball(ball, r.ball, feel.roll);
        x.restore();
      }
    }
    robot(bx, by - ry * k * come - hop, kk, C.night * come);
    x.restore();
    const away = lost ? (clock - lost.from) / 0.9 : 1;
    if (!lost || away >= 1 || CALM) return;
    x.save();
    x.globalAlpha = clamp((1 - away) * 3, 0, 1);
    x.translate(bx + lost.s * kk * 1.7 * away, by - kk * (ry + 0.95 + 2.6 * away - 3.4 * away * away));
    x.rotate(lost.s * away * 8);
    x.scale(kk, kk);
    dress(lost.kind, 1, true);
    x.restore();
  }
  /** The watch throws its hours on the road, all around the robot. They go out one by one. */
  function ticks(cx: number, cy: number, k: number) {
    const left = (play.r.watch / LONG.watch) * 12,
      c = layer.dataset.road === "dark" ? WHITE : INK,
      r = k * 1.05;
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU - Math.PI / 2;
      pen(css(c, 0.8 * clamp(left - i, 0.12, 1) * feel.time), Math.max(2, k * (i % 3 ? 0.035 : 0.06)));
      x.beginPath();
      x.moveTo(cx + Math.cos(a) * r * 0.86, cy + Math.sin(a) * r * 0.232);
      x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.27);
      x.stroke();
    }
  }
  /** What the painted wheel leaves behind. The trail gets thin before it ends. */
  function rainbow() {
    let run: [x: number, y: number, k: number, wide: number][] = [];
    const paint = () => {
      if (run.length > 1)
        BOW.forEach((c, i) => {
          x.fillStyle = css(c);
          x.beginPath();
          for (const [px, py, k, w] of run) x.lineTo(px + (i / 3 - 1) * w * k, py);
          for (const [px, py, k, w] of [...run].reverse()) x.lineTo(px + ((i + 1) / 3 - 1) * w * k + 0.5, py);
          x.closePath();
          x.fill();
        });
      run = [];
    };
    for (const q of trail) {
      if (!q) {
        paint();
        continue;
      }
      const [px, py, k] = at(q[0], q[1], 0);
      run.push([px, py, k, q[2] * clamp((play.r.d - q[0]) / 0.9, 0.3, 1)]);
    }
    paint();
  }
  function beam(rd: number, rx: number) {
    const a = C.night * grow * (mode === "over" ? 0.4 : 1);
    if (a < 0.15) return;
    /* One long soft light on the road, from just before the wheel to some way ahead. */
    const near = at(rd - 0.6, rx, 0),
      mid = at(rd + 3.4, rx, 0),
      far = at(rd + 15, rx, 0),
      wide = 2.1 * mid[2];
    x.globalAlpha = a * 0.75;
    x.drawImage(pool, mid[0] - wide, far[1], wide * 2, Math.max(1, near[1] - far[1]));
    x.globalAlpha = 1;
  }

  /* ---- small reactions ---- */
  const puff = (d: number, px: number, y: number, n: number, power: number, colour: Colour, light = false) => {
    for (let i = 0; i < (CALM ? n / 3 : n); i++) {
      const a = Math.random() * (light ? TAU : Math.PI),
        v = power * lerp(0.3, 1, Math.random());
      dust.push({
        d: d + (Math.random() - 0.5) * 0.2,
        x: px,
        y,
        vd: light ? play.r.v * 0.75 : play.r.v * 0.2,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v * (light ? 1 : 0.6),
        life: 1,
        fade: lerp(1.6, 2.8, Math.random()),
        r: light ? lerp(0.012, 0.03, Math.random()) : lerp(0.03, 0.08, Math.random()),
        colour,
        light,
      });
    }
  };
  const feelMood = (m: Mood, s: number) => {
    mood = m;
    feel.until = clock + s;
  };
  const stir = () => mix(paved(0), WHITE, lerp(0.4, 0.15, C.night));
  /** One step of everything that swings: fork, antenna, arms, head. It has no influence on the rules. */
  function swing() {
    const r = play.r,
      run = mode === "run",
      over = mode === "over",
      dt = STEP,
      since = clock - overAt,
      sunk = over && r.hit === "gap";
    feel.susV += (-feel.sus * 300 - feel.susV * 17) * dt;
    feel.sus = clamp(feel.sus + feel.susV * dt, -0.07, 0.13);
    const drag = run ? -clamp(r.vx * 0.07, -0.7, 0.7) : over && !sunk ? -0.5 : 0;
    feel.antV += ((drag - feel.ant) * 130 - feel.antV * 7) * dt;
    feel.ant = clamp(feel.ant + feel.antV * dt, -1.1, 1.1);
    const boost = run ? r.boost?.kind : "",
      happy = party();
    for (const [part, kind] of [
      ["coil", "spring"],
      ["jet", "jet"],
      ["volt", "battery"],
    ] as const)
      feel[part] += ((boost === kind ? 1 : 0) - feel[part]) * toward(14, dt);
    /* What was found: the umbrella opens when the robot sinks, the ball grows with time and with all it takes along. */
    for (const [part, goal, fast] of [
      ["open", run && r.umbrella && r.air && r.vy < 1.5 && !r.float && !r.dive ? 1 : 0, 20],
      ["time", run && r.watch > 0.3 ? 1 : 0, 7],
      ["ball", run && r.snow ? 0.3 + 0.012 * (LONG.snow - r.snow) + 0.034 * Math.min(r.ball, 8) : 0, r.snow ? 9 : 16],
    ] as const)
      feel[part] += (goal - feel[part]) * toward(fast, dt);
    feel.honk = Math.max(0, feel.honk - dt * 2.4);
    const arms = happy
      ? 2.3 + (CALM ? 0 : 0.35 * Math.sin(clock * 11))
      : over
        ? sunk
          ? 1.9
          : 0.75
        : boost === "jet"
          ? 0.55
          : r.snow
            ? 1.4 + 0.3 * Math.sin(clock * 7)
            : r.air
              ? r.vy > 0
                ? 0.9
                : 1.5
              : feel.duck > 0.5
                ? 0.9
                : run
                  ? 0.3 + 0.08 * Math.sin(r.d * 1.7)
                  : 0;
    feel.arm += (arms - feel.arm) * toward(12, dt);
    feel.duck += ((run && r.duck > 0 ? 1 : 0) - feel.duck) * toward(26, dt);
    feel.lean +=
      ((run ? clamp(r.vx * 0.05, -0.36, 0.36) + (r.snow && !CALM ? 0.09 * Math.sin(clock * 4.3) : 0) : over && since < 0.3 ? -0.22 : 0) -
        feel.lean) *
      toward(16, dt);
    feel.sit += ((over && !sunk && !happy && since > 0.28 ? 1 : 0) - feel.sit) * toward(over ? 13 : 30, dt);
    /* It shows its face while it waits and after a fall, and looks over its shoulder when something was close. */
    const glance = run && clock - feel.glanceAt < 0.42;
    const goal = mode === "idle" || (over && since > 0.3) ? 1 : glance ? 0.62 : 0;
    if (feel.face < 0.03 && goal) feel.turn = glance ? feel.glance : 1;
    feel.face += (goal - feel.face) * toward(glance ? 17 : 9, dt);
    feel.flash = Math.max(0, feel.flash - dt * 4);
  }
  function turn(dt: number) {
    const v = mode === "run" ? play.r.v * play.speed() * warm : mode === "over" && !CALM ? 6 * Math.exp((overAt - clock) * 1.4) : 0;
    feel.wheel = rolled(feel.wheel, v, dt);
    feel.roll = (feel.roll + Math.min(0.34, dt * v * 0.9)) % TAU;
  }
  /** Something flies off the robot and is gone. */
  const lose = (kind: Gear) => {
    lost = { kind, from: clock, s: Math.random() < 0.5 ? -1 : 1 };
  };
  /** Its time is over: the ball bursts, the paint runs dry, everything else flies off. */
  function spent(what: Timed) {
    const { d, x: px } = play.r;
    music.play(what === "snow" ? "burst" : what === "watch" ? "wake" : "end");
    if (what === "snow") {
      feel.shake = CALM ? 0 : 0.6;
      puff(d, px, 0.6, 34, 5, frost());
      puff(d, px, 0.6, 12, 4.5, ORANGE, true);
    } else if (what !== "paint") lose(what);
    if (what === "hat") cheer(24);
  }
  function react() {
    const r = play.r;
    for (const e of play.events) {
      if (e.kind === "lamp") {
        puff(e.d, e.x, e.y, r.boost ? 4 : 7, 3, [255, 190, 60], true);
        feel.flash = 1;
        music.play("lamp", e.chain);
      } else if (e.kind === "land" || e.kind === "hop") {
        const hop = e.kind === "hop";
        feel.susV += hop ? 2.6 : clamp(e.impact * 0.2, 0.3, 2.4);
        music.play(hop ? "hop" : "land", clamp(e.impact / 12, 0, 1));
        puff(r.d, r.x, 0, Math.round(clamp(e.impact, 4, 11)), hop ? 2.4 : 1.7, hop ? mix(TINT.spring, WHITE, 0.4) : stir());
      } else if (e.kind === "near") {
        feelMood("wide", 0.7);
        music.play("near");
        if (e.how === "side") {
          feel.glance = Math.sign(e.x - r.x) || 1;
          feel.glanceAt = clock;
        }
        const px = e.how === "side" ? (e.x + r.x) / 2 : r.x,
          py = e.how === "side" ? 0.6 : e.how === "jump" ? r.y : 1.1;
        puff(r.d, px, py, 14, 4, [255, 226, 130], true);
        notes = notes.filter((n) => !n.near);
        notes.push({ text: t.near + " +" + e.won, side: 0, t: 0, big: true, near: true, colour: [255, 214, 94] });
      } else if (e.kind === "gift") {
        feel.flash = 1;
        feel.shake = CALM ? 0 : 0.35;
        music.play(e.what);
        say.textContent = t[`gift_${e.what}` as const];
        puff(e.d, e.x, e.y, 26, 5, TINT[e.what], true);
        puff(e.d, e.x, e.y, 12, 3, WHITE, true);
        notes = [{ text: t[`gift_${e.what}` as const], side: 0, t: 0, big: true, colour: mix(TINT[e.what], WHITE, 0.72) }];
      } else if (e.kind === "smash") {
        feel.shake = CALM ? 0 : Math.max(feel.shake, 0.45);
        music.play("smash");
        puff(e.d, e.x, 0.7, 16, 5, [255, 150, 60], true);
        puff(e.d, e.x, 0.5, 10, 3, stir());
      } else if (e.kind === "stick") {
        music.play("crunch", r.ball);
        feel.susV += 1.2;
        feel.shake = CALM ? 0 : Math.max(feel.shake, 0.22);
        puff(e.d, e.x, 0.5, 14, 3.4, frost());
        notes.push({ text: "+" + e.won, side: r.ball % 2 ? 1 : -1, t: 0, big: false, colour: WHITE });
      } else if (e.kind === "quack") {
        music.play("quack");
        puff(e.d, e.x, 0.6, 9, 3.4, [255, 226, 110], true);
        notes.push({ text: "+" + e.won, side: e.x < r.x ? -1 : 1, t: 0, big: false, colour: [255, 226, 110] });
      } else if (e.kind === "honk") {
        music.play("honk");
        feel.honk = 1;
        feel.shake = CALM ? 0 : 0.4;
        puff(e.d, e.x + 0.4, 1.1, 8, 3.5, WHITE, true);
        if (!r.horn) lose("horn");
      } else if (e.kind === "gust") {
        music.play("gust");
        puff(e.d, e.x, e.y, 10, 2.4, WHITE);
      } else if (e.kind === "spell") {
        music.play("spell");
        puff(e.d, e.x, e.y, 9, 3, nth(BOW, Math.floor(Math.random() * 6)), true);
      } else if (e.kind === "spent") spent(e.what);
      else if (e.kind === "warn") music.play(e.what === "watch" ? "tock" : "warn");
      else if (e.kind === "end") {
        music.play("end");
        puff(r.d, r.x, r.y + 0.4, 12, 2.6, TINT[e.what], true);
      } else if (e.kind === "lesson") {
        music.play("slow");
        say.textContent = t[`${TOUCH ? "touch" : "key"}_${e.what}` as const];
      } else if (e.kind === "learned") {
        mine.known |= play.known;
        save();
      } else if (e.kind === "helped") {
        music.play("right");
        notes.push({ text: t.right, side: 0, t: 0, big: true, colour: [255, 214, 94] });
      } else if (e.kind === "task") {
        mine.done = play.done;
        save();
        result.solved++;
        music.play("task");
        solved(e.what, e.goal);
        cheer(24);
      } else if (e.kind === "mile") {
        music.play("mile");
        if (e.d >= 1000) cheer(30);
      } else if (e.kind === "beyond") {
        music.play("task");
        notes.push({ text: t.beyond, side: 0, t: 0, big: true, colour: [255, 214, 94] });
        cheer(40);
      } else if (isFind(e)) {
        music.play(e.kind === "watch" ? "slow" : "find");
        feel.flash = 1;
        feelMood("happy", 1);
        puff(e.d, e.x, e.y, 24, 4, [255, 214, 94], true);
        notes.push({ text: t[`gear_${e.kind}` as const], side: 0, t: 0, big: true, colour: [255, 214, 94] });
        if (isHelper(e.kind)) say.textContent = t[`gear_${e.kind}` as const] + ": " + t[`aid_${e.kind}` as const];
        else wear = e.kind;
      } else if (e.kind === "pop") {
        music.play("plop");
        puff(e.d, e.x, e.y + 1.5, 14, 4, nth(BOW, nth([4, 0, 2], r.balloons)), true);
      } else if (e.kind === "saved") {
        music.play("saved");
        feel.shake = CALM ? 0 : 0.8;
        feelMood("wide", 1);
        lose("helmet");
        say.textContent = t.saved;
        puff(e.d, e.x, 0.8, 20, 4.5, [255, 206, 84], true);
        notes = [{ text: t.saved, side: 0, t: 0, big: true, colour: [255, 214, 94] }];
      } else if (e.kind === "fall") {
        feel.shake = CALM ? 0 : 1;
        feel.susV += 1;
        puff(e.d, e.x, 0.3, 14, 2.8, stir());
        music.play("fall");
        fallen();
      }
    }
    play.events.length = 0;
  }
  function particles(dt: number) {
    const r = play.r;
    if (mode === "run" && r.boost && !CALM && grow === 1) {
      const jet = r.boost.kind === "jet",
        n = r.boost.kind === "spring" ? 0 : dt * 46;
      for (let i = Math.random() < n % 1 ? -1 : 0; i < Math.floor(n); i++)
        dust.push({
          d: r.d - 0.1,
          x: r.x + (Math.random() < 0.5 ? -0.13 : 0.13) + (jet ? 0 : (Math.random() - 0.5) * 0.7),
          y: jet ? r.y + 0.1 : Math.random() * 1.1,
          vd: r.v * 0.62,
          vx: (Math.random() - 0.5) * 0.9,
          vy: jet ? -2.6 : 0.3,
          life: jet ? 0.7 : 0.6,
          fade: 2,
          r: jet ? 0.05 : 0.026,
          colour: jet ? mix([255, 170, 80], WHITE, Math.random()) : TINT.battery,
          light: !jet,
        });
    }
    if (mode === "run" && !r.air && !CALM && grow > 0.6 && Math.random() < dt * r.v * (r.duck > 0 ? 7 : 2.6))
      dust.push({
        d: r.d - 0.12,
        x: r.x + (Math.random() - 0.5) * (r.duck > 0 ? 0.4 : 0.14),
        y: 0.03,
        vd: r.v * 0.55,
        vx: (Math.random() - 0.5) * 1.2 - r.vx * 0.12,
        vy: 0.4 + Math.random() * 0.8,
        life: 0.8,
        fade: 2.2,
        r: lerp(0.02, 0.055, Math.random()),
        colour: r.snow ? frost() : stir(),
        light: false,
      });
    for (const p of dust) p.life -= dt * p.fade;
    dust = dust.filter((p) => p.life > 0);
    for (const p of dust) {
      p.vy -= (p.light ? 5 : 1.2) * dt;
      p.vx *= 1 - dt * 2;
      p.x += p.vx * dt;
      p.y = Math.max(0, p.y + p.vy * dt);
      p.d += p.vd * dt;
      const [px, py, k, z] = at(p.d, p.x, p.y);
      if (z < -2) continue;
      x.globalAlpha = p.life * (p.light ? 1 : 0.55) * clamp((z + 2) / 1.5, 0, 1);
      disc(px, py, p.r * k * (p.light ? p.life : 1.6 - p.life * 0.6), css(p.colour));
    }
    x.globalAlpha = 1;
  }
  /** Plain letters in a soft shadow, readable on every part of the landscape. */
  function shout(text: string, at: number, cy: number, size: number, colour: Colour, a: number) {
    x.globalAlpha = a;
    x.font = `600 ${size}px ${font}`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    const wide = x.measureText(text).width / 2 + 12,
      cx = clamp(at, wide, cam.w - wide);
    x.shadowColor = css(INK, 0.95);
    x.shadowBlur = size * 0.4 * cam.d;
    x.lineJoin = "round";
    x.strokeStyle = css(INK, 0.62);
    x.lineWidth = size * 0.13;
    x.strokeText(text, cx, cy);
    x.shadowBlur = 0;
    x.shadowColor = "transparent";
    x.fillStyle = css(colour);
    x.fillText(text, cx, cy);
    x.globalAlpha = 1;
    x.textBaseline = "alphabetic";
  }
  const big = () => clamp(cam.k * 0.42, 24, 52);
  function words(dt: number, rd: number, rx: number, ry: number) {
    for (const n of notes) n.t += dt;
    notes = notes.filter((n) => n.t < 1.1);
    for (const n of notes) {
      const [px, py, k] = at(rd, rx, ry + (n.big ? 1.75 : 0.75)),
        size = n.big ? big() : big() * 0.55,
        pop = CALM ? 1 : spring(Math.min(1, n.t * 5));
      shout(
        n.text,
        px + n.side * k * 1.25,
        Math.max(cam.low + size, py - ease(Math.min(1, n.t)) * 22),
        size * pop,
        n.colour,
        Math.min(1, n.t * 9, (1.1 - n.t) * 4),
      );
    }
  }
  function arrow(p: readonly (readonly [number, number, ...number[]])[], a: number, k: number) {
    const [ex, ey] = last(p),
      [bx, by] = nth(p, p.length - 3),
      turn = Math.atan2(ey - by, ex - bx),
      s = k * 0.29;
    const line = () => {
      x.beginPath();
      for (const q of p) x.lineTo(q[0], q[1]);
      x.stroke();
    };
    const head = (r: number) => {
      x.beginPath();
      x.moveTo(ex + Math.cos(turn) * r * 1.5, ey + Math.sin(turn) * r * 1.5);
      for (const q of [2.3, -2.3]) x.lineTo(ex + Math.cos(turn + q) * r, ey + Math.sin(turn + q) * r);
      x.closePath();
    };
    x.globalAlpha = a;
    const colour = css(mix(ORANGE, [255, 140, 50], C.night));
    pen(colour, k * 0.17);
    x.lineCap = "butt";
    line();
    head(s);
    x.fillStyle = colour;
    x.fill();
    x.lineWidth = k * 0.05;
    x.lineJoin = "round";
    x.stroke();
    x.globalAlpha = 1;
  }
  /** The lesson in the world: what to do in big letters, and an arrow along the way. */
  let shown = 0,
    taught: { what: Move; ways: number[]; d: number } | null = null;
  function lesson(dt: number, rd: number, rx: number, ry: number) {
    const l = play.lesson;
    if (l && l.show && !l.done) taught = { what: l.what, ways: l.ways, d: l.d };
    shown = clamp(shown + (l && l.show && !l.done ? dt * 5 : -dt * 6), 0, 1);
    if (!shown || !taught) return;
    const { what, ways, d } = taught,
      a = ease(shown),
      steps = Array.from({ length: 15 }, (_, i) => i / 14),
      nod = CALM ? 0 : 0.07 * Math.sin(clock * 7);
    /* To the side: out of the lane, then one round bend forward into the next one. */
    if (what === "side")
      for (const s of ways) {
        const p = at(rd + 0.4, rx + s * 0.62, 0.45),
          q = at(rd + 0.4, rx + s * (LANE + 0.12), 0.45),
          e = at(rd + 3.2, rx + s * LANE, 0.1 + nod);
        const bend = (u: number, i: 0 | 1) => (1 - u) ** 2 * p[i] + 2 * u * (1 - u) * q[i] + u * u * e[i];
        arrow(
          steps.map((u): [number, number] => [bend(u, 0), bend(u, 1)]),
          a,
          p[2],
        );
      }
    else {
      const p = steps.map((q) =>
        at(what === "jump" ? d - 0.3 : rd + 0.6, rx, (what === "jump" ? lerp(0.35, 1.5, q) : lerp(2.05, 1.25, q)) + nod),
      );
      arrow(p, a, last(p)[2]);
    }
    const top = at(d, rx, what === "jump" ? 2.25 : 2.1),
      size = big() * 1.15;
    shout(
      t[`do_${what}` as const],
      top[0],
      Math.max(cam.low + size * 1.1, top[1] - size * 0.7),
      size * (CALM ? 1 : spring(shown)),
      WHITE,
      a,
    );
  }
  /** Around the robot it stays bright; everything else steps back: in a lesson a little, in a pause and at the end more. */
  function stage(dt: number, rd: number, rx: number, ry: number) {
    const goal = mode === "over" || mode === "pause" ? 1 : mode === "run" && play.lesson ? 0.45 * (1 - play.tempo) : 0;
    dim = dt ? lerp(dim, goal, toward(mode === "over" ? 4 : 9, dt)) : goal;
    /* White letters get a darker rim of sky above and behind them. It comes and goes with their colour. */
    const rim = mode === "run" && root.dataset.miniGameSky === "dark" ? 1 : 0;
    shade = dt ? lerp(shade, rim, toward(6, dt)) : rim;
    if (shade > 0.01) {
      const low = Math.max(cam.low * 2, 200),
        g = x.createLinearGradient(0, 0, 0, low);
      for (const [q, v] of [
        [0, 0.3],
        [0.5, 0.26],
        [1, 0],
      ] as const)
        g.addColorStop(q, css([10, 17, 48], v * shade));
      x.fillStyle = g;
      x.fillRect(-12, -12, cam.w + 24, low + 12);
    }
    /* While the watch runs, the world is a little bluer, like in a dream. */
    if (feel.time > 0.02 && mode === "run") {
      x.fillStyle = css([70, 96, 200], 0.12 * feel.time);
      x.fillRect(-12, -12, cam.w + 24, cam.h + 24);
    }
    if (dim < 0.01) return;
    const [px, py, k] = at(rd + 0.6, rx, ry + 0.6),
      far = Math.hypot(cam.w, cam.h) * 0.62,
      g = x.createRadialGradient(px, py, k * 1.1, px, py, far);
    for (const [q, v] of [
      [0, 0],
      [0.12, 0.16],
      [0.3, 0.52],
      [0.6, 0.74],
      [1, 0.84],
    ] as const)
      g.addColorStop(q, css([10, 17, 48], v * dim));
    x.fillStyle = g;
    x.fillRect(-12, -12, cam.w + 24, cam.h + 24);
    if (mode === "run") return;
    /* The letters of pause and end lie on an even, darker sky. */
    const low = cam.h * 0.56,
      h = x.createLinearGradient(0, 0, 0, low);
    for (const [q, v] of [
      [0, 0.18],
      [0.55, 0.42],
      [0.76, 0.54],
      [1, 0],
    ] as const)
      h.addColorStop(q, css([10, 17, 48], v * dim));
    x.fillStyle = h;
    x.fillRect(-12, -12, cam.w + 24, low + 12);
  }
  /** How long a gift still lasts: its ball, and marks like those between the lanes that go out one by one. */
  function gauge() {
    const b = play.r.boost;
    if (!b || mode === "over") return;
    const s = clamp(cam.k / 115, 0.66, 1.15),
      n = 8,
      step = 23 * s,
      r = 19 * s,
      top = (cam.gy + cam.h) / 2 + 6 * s,
      left = cam.cx - (n * step) / 2 + r,
      full = share() * n,
      c: Colour = layer.dataset.road === "dark" ? WHITE : [4, 6, 12];
    for (let i = 0; i < n; i++) {
      const on = clamp(full - i, 0, 1),
        wide = step - 7 * s;
      block(left + i * step, top - 3.5 * s, wide, 7 * s, 0, css(c, 0.26));
      if (on && !(b.warned && !CALM && (clock * 5) % 1 > 0.6)) block(left + i * step, top - 3.5 * s, wide * on, 7 * s, 0, css(c));
    }
    disc(left - r - 9 * s, top, r, css(TINT[b.kind]));
    pen("#fff", 2 * s);
    x.beginPath();
    x.arc(left - r - 9 * s, top, r, 0, TAU);
    x.stroke();
    x.save();
    x.translate(left - r - 9 * s, top);
    x.scale(r * 1.42, r * 1.42);
    emblem(b.kind);
    x.restore();
  }
  /** Air that rushes past while the battery drives, and more of it while the jetpack flies. */
  function rush() {
    const fast = Math.max(feel.volt * 0.8, feel.jet),
      n = feel.jet > feel.volt ? 38 : 22;
    if (fast < 0.05 || CALM) return;
    const cx = cam.cx,
      cy = cam.hz + cam.k * 0.6,
      far = Math.hypot(cam.w, cam.h) * 0.6;
    pen(css(WHITE, 0.55 * fast), 2.5);
    x.beginPath();
    for (let i = 0; i < n; i++) {
      const go = (clock * lerp(1.6, 2.6, hash(i, 221)) + hash(i, 222)) % 1,
        a = hash(i + Math.floor(clock * 2) * 31, 223) * TAU,
        r = far * lerp(0.42, 1, go);
      x.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.8);
      x.lineTo(cx + Math.cos(a) * (r + far * 0.12 * fast), cy + Math.sin(a) * (r + far * 0.12 * fast) * 0.8);
    }
    x.stroke();
  }
  /** Writes down where the painted wheel was, and forgets what is out of sight. */
  function track() {
    const { d, x: px, y, paint } = play.r,
      end = trail.at(-1);
    if (paint > 0 && y < 0.03 && !play.r.boost && !play.r.snow) {
      if (!end || d - end[0] > 0.22) trail.push([d, px, 0.3 * Math.min(1, paint / 2.5)]);
    } else if (end) trail.push(null);
    while (trail.length && (!trail[0] || trail[0][0] < d - 8)) trail.shift();
  }
  function cheer(n: number) {
    if (CALM) return;
    for (let i = 0; i < n; i++) {
      const s = i % 2 ? 1 : -1,
        v = Math.random();
      dust.push({
        d: play.r.d + (Math.random() - 0.5),
        x: play.r.x + s * 1.5,
        y: 0.2,
        vd: mode === "run" ? play.r.v : 0,
        vx: -s * lerp(-0.6, 2.4, Math.random()),
        vy: lerp(4, 8.6, v),
        life: 1.2,
        fade: lerp(0.5, 0.85, Math.random()),
        r: lerp(0.025, 0.055, Math.random()),
        colour: nth(GOLD, i % 4),
        light: true,
      });
    }
  }

  /* ---- one picture ---- */
  function world(dt: number, rd: number, rx: number, ry: number) {
    const { w, h } = cam;
    paintBulb();
    x.save();
    if (feel.shake > 0) {
      feel.shake = Math.max(0, feel.shake - dt * 4);
      const s = feel.shake,
        big = 1 + (14 * s) / Math.min(w, h); // a little larger, so the edges stay covered
      x.translate(w / 2 + Math.sin(clock * 70) * s * 6, h / 2 + Math.cos(clock * 57) * s * 5);
      x.scale(big, big);
      x.translate(-w / 2, -h / 2);
    }
    /* While the world comes, the front runs from the lower edge of the screen to the horizon. */
    const edge = cam.water + (cam.hy * cam.f) / (52 + cam.back) + (cam.bulge * 52 * 52 * cam.f) / (52 + cam.back);
    cam.front = grow < 1 ? lerp(h + 10, edge - 30, ease(grow)) : 0;
    x.globalAlpha = ease(clamp(grow * 1.7, 0, 1));
    backdrop(ease(clamp((grow - 0.12) / 0.88, 0, 1)), grow < 1 ? Math.max(0, cam.front - edge) : 0);
    x.globalAlpha = 1;

    const items: [number, () => void][] = [],
      add: Add = (d, draw) => {
        if (d > view.d - 3.2 && d < view.d + AHEAD) items.push([d, draw]);
      };
    for (let i = Math.floor((view.d - 4) / BESIDE); i * BESIDE < view.d + AHEAD; i++)
      for (const s of [-1, 1]) add(i * BESIDE + 2, () => hill(i, s));
    for (let i = Math.floor((view.d - 4) / 6.4); i * 6.4 < view.d + 62; i++) for (const s of [-1, 1]) add(i * 6.4, () => post(i * 6.4, s));
    for (let i = Math.floor((view.d - 4) / 3); i * 3 < view.d + 90; i++)
      for (const s of [-1, 1]) {
        const d = i * 3 + 1.4;
        if (hash(i, 131 + s) > lerp(0.1, 0.62, noise(i / 6, 133 + s)) * (1 - 0.6 * land(d, 2) - 0.45 * land(d, 4))) continue;
        const lat = s * lerp(3.7, 8, hash(i, 135 + s));
        add(d, () => {
          const [px, py, k, z] = at(d, lat, 0);
          if (px > -120 && px < w + 120) tree(px, py + 0.05 * k, k * lerp(1.2, 2.5, hash(i, 137 + s)) * popped(py), z, d, i);
        });
      }
    for (let i = Math.floor((view.d - 24) / 13); i * 13 < view.d + 84; i++)
      for (const s of [-1, 1]) {
        const q = landmark(i, s);
        if (q) add(...q);
      }
    for (let m = Math.max(1, Math.ceil((view.d - 3) / MILE)) * MILE; m < view.d + 90; m += MILE) add(m, () => gate(m));
    if (play.far) add(play.far, () => flag(play.far));
    neighbours(add);
    lights(add, rd);
    for (const q of play.things) add(q.d + flown(q), () => thing(q));
    for (const g of play.gaps) add(g.a - 0.12, () => beacon(g));
    for (const q of play.gifts) if (!q.got) add(q.d, () => present(q));
    for (const q of play.finds) if (!q.got) add(q.d, () => treasure(q));
    for (const l of play.lamps) if (!l.got) add(l.d, () => lamp(l));
    if (trail.length) add(rd + 0.01, rainbow);
    add(rd, () => rider(rd, rx, ry));
    items.sort((a, b) => b[0] - a[0]);

    const runs = stretches();
    let i = 0;
    const until = (d: number) => {
      for (let q = items[i]; q && q[0] > d; q = items[++i]) q[1]();
    };
    if (runs.length) until(last(last(runs))[4]);
    for (let j = runs.length - 1; j >= 0; j--) {
      const run = nth(runs, j);
      ground(run);
      road(run);
      if (!j) beam(rd, rx);
      until(j ? last(nth(runs, j - 1))[4] : -1e9);
    }
    if (!runs.length) rider(rd, rx, ry);
    flakes(rd);
    rush();
    stage(dt, rd, rx, ry);
    fireworks();
    particles(dt * (mode === "run" ? play.speed() : 1));
    x.restore();
    lesson(dt, rd, rx, ry);
    gauge();
    words(dt, rd, rx, ry + feel.ball * 1.8);
  }
  function draw(dt: number) {
    const k = clamp(bank / STEP, 0, 1),
      r = play.r,
      rd = lerp(was.d, r.d, k),
      rx = lerp(was.x, r.x, k),
      ry = lerp(was.y, r.y, k);
    if (Math.floor(clock * 3) !== Math.floor((clock - dt) * 3) || !dt) isDark = o.dark();
    if (!cam.w) return;
    x.setTransform(cam.d, 0, 0, cam.d, 0, 0);
    x.clearRect(0, 0, cam.w, cam.h);
    C = colours(isDark, sky);
    hint = dt ? lerp(hint, hinted, toward(6, dt)) : hinted;
    turn(dt);
    if (grow) {
      visits();
      look(dt, rd, rx, ry);
      world(dt, rd, rx, ry);
    } else {
      look(dt, rd, rx, ry);
      robot(cam.w / 2, cam.h - FOOT, SMALL, isDark ? 0.55 : 0);
    }
    if (oldAlpha > 0) {
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.globalAlpha = ease(oldAlpha);
      x.drawImage(old, 0, 0);
      x.globalAlpha = 1;
      oldAlpha = Math.max(0, oldAlpha - dt / 0.36);
    }
  }
  const tell = (e: HTMLElement, name: string, value: string) => {
    if (e.dataset[name] !== value) e.dataset[name] = value;
  };
  const light = (c: Colour) => {
    const part = (v: number) => ((v / 255 + 0.055) / 1.055) ** 2.4;
    return 0.2126 * part(c[0]) + 0.7152 * part(c[1]) + 0.0722 * part(c[2]) + 0.05;
  };
  /**
   * „dark“ asks for white letters. `down` and `up`: how far the ground behind them gets darker for white letters and
   * lighter for dark ones. What is there stays until the other one is clearly better.
   */
  const letters = (places: Colour[], down: number, up: number, now?: string) => {
    const white = 1.05 / Math.max(...places.map((c) => light(mix(c, [10, 17, 48], down)))),
      black = Math.min(...places.map((c) => light(mix(c, WHITE, up)))) / 0.052;
    return white > black * (now === "dark" ? 0.9 : 1.1) ? "dark" : "light";
  };
  /** Score, colours of the letters. Touches the page only when something changed. */
  const put = (e: HTMLElement, text: string) => {
    if (e.textContent !== text) e.textContent = text;
  };
  function scoreboard() {
    if (mode === "idle") return;
    put(points, number(play.score));
    const f = play.factor();
    put(times, f > 1 ? "×" + f : "");
    times.style.opacity = f > 1 ? clamp(play.hot / 1.5, 0.55, 1).toFixed(2) : "0";
    put(best, record ? t.record + " " + number(Math.max(record, play.score)) : t.points);
    /* All letters are near-black or white, whichever is easier to read: above on the sky, below on the road. */
    const sky = [cam.low - 16, 30, 104].map((y) => {
      const u = y / cam.hz;
      return u < 0.55 ? mix(C.top, C.high, Math.max(0, u / 0.55)) : mix(C.high, C.low, Math.min(1, (u - 0.55) / 0.45));
    });
    tell(root, "miniGameSky", mode === "run" ? letters(sky, 0.2, 0, root.dataset.miniGameSky) : "dark");
    tell(layer, "road", letters([paved(0), paved(-3)], 0.3, 0.3, layer.dataset.road));
    if (mode === "run") {
      sign(play.lesson);
      music.wind(play.r.boost ? { battery: 0.1, jet: 0.22, spring: 0 }[play.r.boost.kind] : 0);
    }
    tasks();
    hints();
    if (mode === "over") tally();
  }
  function frame(now: number) {
    picture = requestAnimationFrame(frame);
    const since = now - lastAt;
    if (lastAt && mode === "pause" && since < (CALM ? 120 : 30)) return;
    const dt = lastAt ? Math.min(0.05, since / 1000) : 0;
    lastAt = now;
    clock += dt;
    /* A slow device draws fewer pixels instead of fewer pictures. */
    if (mode === "run" && slow < 2) {
      late = since > 24 ? late + since : Math.max(0, late - 10);
      if (late > 900) {
        slow++;
        late = 0;
        fit();
      }
    }
    makeWay();
    if (mode === "run") {
      warm = Math.min(1, warm + dt * 1.6);
      sky.step(dt * warm);
      const next = treats[0];
      if (next && play.r.d > next.d && !play.r.boost && play.drop(next.kind)) treats.shift();
    }
    if (mode === "idle") {
      grow = Math.max(0, grow - dt / 0.5);
      if (!grow) return gone();
    } else if (grow < 1) {
      grow = Math.min(1, grow + dt / 1.15);
      /* The title has found its place while the sky still rises, so nothing bright ever gets behind it. */
      if (grow > 0.6) {
        measure();
        settle(1);
      }
    }
    if (mode !== "idle" && texts.length) settle(toward(2, dt));
    const from = play.r.d;
    if (mode === "run" || mode === "over") {
      bank += dt * warm * (mode === "run" ? play.speed() : 1);
      while (bank >= STEP) {
        const r = play.r;
        was.d = r.d;
        was.x = r.x;
        was.y = r.y;
        const ground = !r.air;
        play.tick();
        swing();
        if (ground && r.air && r.jumped) {
          feel.susV -= 1.4;
          music.play("jump");
        }
        bank -= STEP;
        if (play.events.length) react();
      }
    } else if (mode === "idle") for (let i = 0; i < dt / STEP; i++) swing();
    drift += Math.max(0, play.r.d - from);
    if (mode === "run") track();
    if (party() && !CALM && clock % 0.62 < dt) feel.susV += 1.9;
    draw(dt);
    scoreboard();
  }
  sizes.observe(layer);
  start();
  return {
    updated() {
      ended = true;
      if (mode === "over") {
        cardTop.textContent = t.ended;
        againText.textContent = t.cont;
      }
    },
    leave,
    stop,
  };
};
