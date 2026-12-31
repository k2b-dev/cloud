import { expect, test } from "bun:test";
import { manualClock } from "../../../test/manual-clock";
import { createEdgeSteps, edgeOf, edgeScroll, WEEK_PACE } from "./edge";
import { createGlide } from "./glide";
import { bandSteps } from "./measures";
import { createRolls } from "./rolls";
import { SCALE, type ScaleStep } from "./steps";
import { beginsStroke, createSwipe, freshStroke } from "./swipe";
import { createWheel, type WheelCover, type WheelStep } from "./wheel";
import { createZoom, placeOfWeeks, restingStep, type Stretch } from "./zoom";

/** Numbers in a fixed order that look random: the same on every run. */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

/** Pages of 1,000 px with a glide, as the hours of a week have them. */
const pages = (still = false) => {
  const clock = manualClock();
  const glide = createGlide(clock, () => still);
  let position = 30_000;
  let page = 30;
  const turns: number[] = [];
  const swipe = createSwipe(clock, {
    size: () => 1000,
    position: () => position,
    move: (to) => {
      position = to;
    },
    page: () => page,
    take: glide.stop,
    turnTo(to) {
      turns.push(to - page);
      page = to;
      const from = position;
      glide.run(200, (share) => {
        position = from + (to * 1000 - from) * share;
      });
    },
  });
  return { clock, swipe, turns, at: () => position / 1000, page: () => page };
};

/** The steps of one swipe on a trackpad: it speeds up, then rolls out for a long time. */
const swing = (peak = 42) => {
  const steps = [2, 6, 14, 28, peak];
  for (let step = peak * 0.945; step > 0.6; step *= 0.945) steps.push(step);
  return steps;
};
/** Plays steps every 8 ms. `join` says how many of them the browser hands over as one. */
const play = (target: ReturnType<typeof pages>, steps: readonly number[], join: () => number = () => 1, across = 0) => {
  for (let index = 0; index < steps.length; ) {
    const count = Math.min(join(), steps.length - index);
    target.clock.run(8 * count);
    const sum = steps.slice(index, index + count).reduce((all, step) => all + step, 0);
    target.swipe.step(sum, across * count, target.clock.now());
    index += count;
  }
};

type Step = { time: number; way: number };
/** Eight steps that grow, then a long way of rolling out, one every 8 ms, in whole px as a browser reports them. */
const trackpad = (peak: number, begin = 0): Step[] =>
  Array.from({ length: 78 }, (_, at) => ({
    time: begin + at * 8,
    way: Math.round(at < 8 ? (peak * (at + 1)) / 8 : peak * 0.945 ** (at - 8)),
  })).filter(({ way }) => way);
const between = (random: () => number, from: number, to: number) => from + random() * (to - from);
/** The browser hangs now and then: everything that comes meanwhile becomes one step. */
const joined = (random: () => number, steps: readonly Step[], hang: number): Step[] => {
  const out: Step[] = [];
  let free = 0;
  for (const step of steps) {
    const last = out.at(-1);
    if (last && step.time < free) out[out.length - 1] = { time: step.time, way: last.way + step.way };
    else {
      out.push(step);
      free = random() < 0.3 ? step.time + between(random, 0, hang) : step.time;
    }
  }
  return out;
};
/** A busy machine: the steps keep their size and come at uneven times. */
const uneven = (random: () => number, ways: readonly number[], gap: number): Step[] => {
  let time = 0;
  return ways.map((way) => {
    time += random() < 0.3 ? between(random, 8, gap) : between(random, 8, 18);
    return { time, way };
  });
};
/** Swipes out of 3,000 that count as another number of movements than `wanted`, in percent. */
const miscounted = (wanted: number, make: () => Step[]): number => {
  let wrong = 0;
  for (let round = 0; round < 3000; round++) {
    const stroke = freshStroke();
    if (make().filter(({ way, time }) => beginsStroke(stroke, way, time)).length !== wanted) wrong++;
  }
  return (wrong / 3000) * 100;
};

test("a swipe never counts twice, whether the browser joins its steps or hands them over at uneven times", () => {
  const random = seeded(20_270_310);
  const wrong: string[] = [];
  const never = (what: string, make: () => Step[]) => miscounted(1, make) > 0 && wrong.push(what);
  for (const peak of [20, 40, 90]) {
    for (const hang of [0, 30, 60, 100]) never(`peak ${peak}, hangs up to ${hang} ms`, () => joined(random, trackpad(peak), hang));
  }
  const short = Array.from({ length: 12 }, (_, at) => Math.round((400 * Math.sin((Math.PI * (at + 0.6)) / 12.2) * 1.57) / 12));
  const long = Array.from({ length: 45 }, (_, at) => Math.round(at < 5 ? 14 * (at + 1) : 70 * 0.9 ** (at - 4))).filter(Boolean);
  for (const gap of [20, 40, 70, 100]) {
    never(`a short one, gaps up to ${gap} ms`, () => uneven(random, short, gap));
    never(`a long one, gaps up to ${gap} ms`, () => uneven(random, long, gap));
  }
  expect(wrong).toEqual([]);
});

test("a second swipe in the middle of rolling out counts, and is lost only when the browser hangs right then", () => {
  const random = seeded(20_270_310);
  const twice = (after: number, hang: number) =>
    miscounted(2, () => joined(random, [...trackpad(40).filter(({ time }) => time < after), ...trackpad(40, after)], hang));
  expect([twice(200, 0), twice(250, 0)]).toEqual([0, 0]);
  expect(twice(250, 30)).toBeLessThanOrEqual(1);
  expect(twice(250, 60)).toBeLessThanOrEqual(5);
  expect(twice(350, 60)).toBeLessThanOrEqual(0.5);
  expect(twice(350, 100)).toBeLessThanOrEqual(2);
});

test("one swipe turns one page however the browser joins its steps, and a second one a second page", () => {
  const random = seeded(11);
  for (let round = 0; round < 1500; round++) {
    const target = pages();
    target.clock.run(1000);
    const often = random();
    const join = () => (random() < often ? 2 + Math.floor(random() * 11) : 1);
    play(target, swing(20 + random() * 80), join);
    expect({ round, page: target.page() }).toEqual({ round, page: 31 });
    target.clock.run(250);
    play(target, swing(20 + random() * 80), join);
    target.clock.run(400);
    expect({ round, page: target.page(), at: target.at() }).toEqual({ round, page: 32, at: 32 });
  }
});

test("five quick swings are five pages, taken over in the middle of the glide, and back again", () => {
  const target = pages();
  target.clock.run(1000);
  for (let index = 0; index < 5; index++) play(target, swing().slice(0, 30));
  expect(target.page()).toBe(35);
  for (let index = 0; index < 5; index++)
    play(
      target,
      swing()
        .slice(0, 30)
        .map((step) => -step),
    );
  target.clock.run(400);
  expect([target.page(), target.at()]).toEqual([30, 30]);
});

test("a gentle swipe back right after a page turned turns it back, however small its first steps are", () => {
  for (const after of [20, 30, 45, 60]) {
    for (const back of [
      [-1, -2, -3, -5, -8, ...Array(12).fill(-9)],
      [-4, -4, ...Array(12).fill(-9)],
      Array(24).fill(-4),
      Array(60).fill(-2),
    ]) {
      const target = pages();
      target.clock.run(1000);
      play(target, swing().slice(0, after));
      expect({ after, page: target.page() }).toEqual({ after, page: 31 });
      play(target, back);
      target.clock.run(400);
      expect({ after, back, page: target.page(), at: target.at() }).toEqual({ after, back, page: 30, at: 30 });
    }
  }
});

test("single small steps back while a turned page rolls out are no swipe back", () => {
  const stroke = freshStroke();
  let time = 0;
  const begins = (step: number) => {
    time += 8;
    return beginsStroke(stroke, step, time);
  };
  expect(swing().slice(0, 30).filter(begins)).toEqual([2]);
  stroke.spent = true;
  expect(
    swing()
      .slice(30)
      .flatMap((step) => [step, -4])
      .filter(begins),
  ).toEqual([]);
});

test("a short way goes back to its place, and a slow pull turns once it is let go", () => {
  const target = pages();
  target.clock.run(1000);
  play(
    target,
    Array.from({ length: 10 }, () => 6),
  );
  expect(target.at()).toBeCloseTo(30.06, 5);
  target.clock.run(400);
  expect([target.page(), target.at()]).toEqual([30, 30]);
  play(
    target,
    Array.from({ length: 14 }, () => 6),
  );
  expect(target.page()).toBe(30);
  target.clock.run(400);
  expect([target.page(), target.at()]).toEqual([31, 31]);
});

test("a moment of hesitation loses no swipe, and neither does one that begins right after a page turned", () => {
  const steps = (count: number) => Array.from({ length: count }, () => 12);
  const target = pages();
  target.clock.run(1000);
  // Shorter than the pause between two movements, but long enough to let go of a page that has hardly moved.
  play(target, steps(4));
  target.clock.run(112);
  play(target, steps(8));
  target.clock.run(400);
  expect([target.page(), target.at()]).toEqual([31, 31]);
  play(target, steps(7));
  target.clock.run(136);
  expect([target.page(), target.at() < 31.55]).toEqual([32, true]);
  play(target, steps(7));
  target.clock.run(400);
  expect([target.page(), target.at()]).toEqual([33, 33]);
});

test("what still comes of a swipe that was dropped does nothing, whenever that was, and the next swipe counts", () => {
  for (let after = 1; after < swing().length; after++) {
    const target = pages();
    target.clock.run(1000);
    play(target, swing().slice(0, after));
    target.swipe.drop();
    const page = target.page();
    play(target, swing().slice(after));
    target.clock.run(400);
    expect({ after, page: target.page() }).toEqual({ after, page });
    play(target, swing());
    expect({ after, page: target.page() }).toEqual({ after, page: page + 1 });
  }
});

test("the first 4 px decide: a slanted scroll never moves the page, and a clear turn needs no pause", () => {
  const target = pages();
  target.clock.run(1000);
  for (let index = 0; index < 20; index++) {
    target.clock.run(8);
    expect(target.swipe.step(5, 9, target.clock.now())).toBe(false);
  }
  expect(target.at()).toBe(30);
  target.clock.run(8);
  expect(target.swipe.step(20, 1, target.clock.now())).toBe(true);
  expect(target.at()).toBeCloseTo(30.02, 5);
});

test("a glide ends at once when asked, stays where it is when taken, and never begins with reduced motion", () => {
  const clock = manualClock();
  let still = false;
  const glide = createGlide(clock, () => still);
  const drawn: number[] = [];
  let done = 0;
  const run = () =>
    glide.run(
      200,
      (share) => drawn.push(share),
      () => done++,
    );
  run();
  clock.run(100);
  expect(drawn.at(-1)).toBeGreaterThan(0.8);
  glide.finish();
  expect([drawn.at(-1), done, glide.running()]).toEqual([1, 1, false]);
  run();
  clock.run(50);
  const before = drawn.length;
  glide.stop();
  clock.run(500);
  expect([drawn.length, done]).toEqual([before, 1]);
  still = true;
  run();
  expect([drawn.at(-1), done]).toEqual([1, 2]);
});

const wheel = (use: Parameters<typeof createWheel>[0]["use"]) => {
  const calls: string[] = [];
  const begun: number[] = [];
  let locked = false;
  const clock = manualClock();
  const { step: listen, drop } = createWheel({
    clock,
    use,
    zoom: { by: (factor, _at, whole) => calls.push(`zoom ${factor.toFixed(2)}${whole ? " whole" : ""}`), end: () => {} },
    turn: (by, what) => calls.push(`${what} ${by}`),
    height: () => 800,
    locked: () => locked,
    begins: () => begun.push(time),
  });
  let time = 1000;
  /** `hangs`: the page is busy all the time before this step. */
  const send = (after: number, step: Partial<WheelStep>, cover?: WheelCover, hangs = false) => {
    time += after;
    if (hangs) clock.hang(after);
    // What became due meanwhile runs before the step or after it, and here it is the worse of the two.
    clock.run(hangs ? 0 : after);
    let prevented = false;
    const event = {
      deltaX: 0,
      deltaY: 0,
      deltaMode: 0,
      ctrlKey: false,
      shiftKey: false,
      clientX: 0,
      clientY: 0,
      ...step,
      timeStamp: time,
      preventDefault: () => {
        prevented = true;
      },
    };
    listen(event, cover);
    return prevented;
  };
  /** The page runs one task of `task` ms after the other for `ms`, and gets to everything else only in between. */
  const busy = (ms: number, task: number) => {
    for (const end = time + ms; time < end; time += task + 4) {
      clock.hang(task);
      clock.run(4);
    }
  };
  return { calls, begun, send, busy, drop, lock: () => (locked = true) };
};

test("a notch of a wheel turns a page or a tall week, and a trackpad stays a trackpad for the whole movement", () => {
  const steps: string[] = [];
  const swipe = { step: (along: number, across: number) => steps.push(`${along},${across}`) > 0, drop: () => {}, holding: () => false };
  const hours = wheel(() => ({ pages: { axis: "x", swipe } }));
  expect(hours.send(200, { deltaY: 100, wheelDeltaY: -120, shiftKey: true })).toBe(true);
  hours.send(50, { deltaY: 100, wheelDeltaY: -120, shiftKey: true });
  hours.send(70, { deltaX: -3, deltaMode: 1 });
  expect(hours.calls).toEqual(["page 1", "page -1"]);
  expect(hours.send(200, { deltaY: 100, wheelDeltaY: -120 })).toBe(false);
  // 40 px of a trackpad report -120 too, and in the middle of a movement nothing is decided again
  hours.send(200, { deltaX: 40, wheelDeltaX: -120 });
  hours.send(8, { deltaX: 100, wheelDeltaX: -120 });
  expect([steps, hours.calls.length]).toEqual([["40,0", "100,0"], 2]);
  let tall = false;
  const band = wheel(() => ({ tallRows: () => tall }));
  expect(band.send(200, { deltaY: 100, wheelDeltaY: -120 })).toBe(false);
  tall = true;
  expect(band.send(200, { deltaY: 100, wheelDeltaY: -120 })).toBe(true);
  expect(band.calls).toEqual(["row 1"]);
});

test("another view that opens while a swipe rolls out gets the rest of it, but does not turn", () => {
  const [week, day] = [pages(), pages()];
  let open = week;
  const { send } = wheel(() => ({ pages: { axis: "x", swipe: open.swipe } }));
  const steps = swing();
  for (const [at, deltaX] of steps.entries()) {
    if (at === 20) open = day;
    for (const { clock } of [week, day]) clock.run(8);
    expect(send(at ? 8 : 1000, { deltaX })).toBe(true);
  }
  day.clock.run(400);
  expect([week.page(), day.page(), day.at()]).toEqual([31, 30, 30]);
  for (const deltaX of steps) {
    day.clock.run(8);
    send(8, { deltaX });
  }
  day.clock.run(400);
  expect([day.page(), day.at()]).toEqual([31, 31]);
});

test("a pinch never reaches the page, and typed text keeps the zoom and the pages of a year where they are", () => {
  const { calls, send, lock } = wheel(() => ({ tallRows: () => true }));
  expect(send(200, { deltaY: -7.5, ctrlKey: true })).toBe(true);
  send(10, { deltaY: 100, wheelDeltaY: -120, ctrlKey: true });
  expect(calls).toEqual(["zoom 1.11", "zoom 0.83 whole"]);
  lock();
  expect(send(10, { deltaY: -7.5, ctrlKey: true })).toBe(true);
  expect(calls.length).toBe(2);
  const steps: number[] = [];
  const swipe = { step: (along: number) => steps.push(along) > 0, drop: () => {}, holding: () => false };
  const year = wheel(() => ({ pages: { axis: "y", swipe } }));
  year.send(200, { deltaY: 40 });
  year.lock();
  expect([year.send(200, { deltaY: 40 }), steps]).toEqual([true, [40]]);
  // The hours take the window with the text along, so their pages still turn.
  const hours = wheel(() => ({ pages: { axis: "x", swipe } }));
  hours.lock();
  hours.send(200, { deltaX: 30 });
  expect(steps).toEqual([40, 30]);
});

test("over a small window on the picture, swiping and zooming go to the picture, and only the window scrolls", () => {
  const cover = { scrolls: false };
  const steps: number[] = [];
  const swipe = { step: (along: number) => steps.push(along) > 1, drop: () => {}, holding: () => false };
  const hours = wheel(() => ({ pages: { axis: "x", swipe } }));
  expect(hours.send(200, { deltaX: 30 }, cover)).toBe(true);
  expect(hours.send(200, { deltaY: 100, wheelDeltaY: -120, shiftKey: true }, cover)).toBe(true);
  expect(hours.send(200, { deltaY: -7.5, ctrlKey: true }, cover)).toBe(true);
  expect([steps, hours.calls]).toEqual([[30], ["page 1", "zoom 1.11"]]);
  const band = wheel(() => ({ tallRows: () => true }));
  expect(band.send(200, { deltaY: 100, wheelDeltaY: -120 }, cover)).toBe(true);
  const year = wheel(() => ({ pages: { axis: "y", swipe } }));
  expect(year.send(200, { deltaY: 40 }, cover)).toBe(true);
  // What is longer than its place in the window scrolls there, and sideways nothing does.
  const list = { scrolls: true };
  for (const view of [hours, band, year]) {
    expect(view.send(200, { deltaY: 100, wheelDeltaY: -120 }, list)).toBe(false);
    expect(view.send(200, { deltaY: 100, wheelDeltaY: -120, shiftKey: true }, list)).toBe(true);
    expect(view.send(200, { deltaY: -7.5, ctrlKey: true }, list)).toBe(true);
  }
  expect(steps).toEqual([30]);
  expect(band.calls).toEqual(["zoom 1.11"]);
});

/** A calendar of 700 px whose views only remember their size. */
const zoomed = (start: ScaleStep) => {
  const clock = manualClock();
  let step = start;
  const room = 700;
  const band = bandSteps(SCALE, room, true);
  const viewOf = (at: ScaleStep) => (at === "year" ? "year" : at === "day" || at === "week" ? "hours" : "weeks");
  const sizeOf = (at: ScaleStep) =>
    viewOf(at) === "weeks" ? room / band.find((other) => other.step === at)!.weeks : at === "year" ? 1 : 52;
  let size = sizeOf(start);
  const opened: string[] = [];
  let holds = 0;
  const stretch: Stretch = {
    hold: () => {},
    size: () => size,
    limits: () =>
      viewOf(step) === "weeks"
        ? { least: room / band.at(-1)!.weeks, most: room / band[0]!.weeks }
        : step === "year"
          ? { least: 1, most: 1 }
          : { least: 27, most: 168 },
    to: (next) => {
      size = viewOf(step) === "hours" ? Math.max(27, Math.min(168, next)) : next;
    },
    rest: (next) => {
      if (next) step = next;
      if (viewOf(step) !== "hours") size = sizeOf(step);
      return undefined;
    },
  };
  const zoom = createZoom(clock, {
    picture: () => ({ view: viewOf(step), id: viewOf(step) === "hours" ? step : viewOf(step), stretch }),
    step: () => step,
    offered: () => SCALE,
    band: () => ({ steps: band, room }),
    rest: stretch.rest,
    hold: () => {
      holds++;
      return () => void holds--;
    },
    open: (next) => {
      opened.push(next);
      step = next;
      size = sizeOf(next);
    },
  });
  const pinch = (factor: number, frames = 20) => {
    for (let index = 0; index < frames; index++) {
      zoom.by(factor ** (1 / frames), { x: 0, y: 0 });
      clock.run(16);
    }
  };
  return { clock, zoom, pinch, opened, step: () => step, size: () => size, holds: () => holds };
};

test("a small pull goes one step on and never falls back, and a larger one to the closest step", () => {
  const small = zoomed("4weeks");
  small.pinch(1.1);
  small.clock.run(200);
  expect(small.step()).toBe("3weeks");
  const none = zoomed("4weeks");
  none.pinch(1.04);
  none.clock.run(200);
  expect(none.step()).toBe("4weeks");
  const large = zoomed("month");
  large.pinch(2.9);
  large.clock.run(200);
  expect(large.step()).toBe("2weeks");
});

test("a page that hangs in the middle of a pinch does not make two of it", () => {
  const { zoom, clock, step } = zoomed("month");
  for (const pause of [16, 175, 16, 175]) {
    zoom.by(1.45 ** (1 / 4), { x: 0, y: 0 });
    // The 170 ms are over by then, and the next frame, which would end the gesture, is 1 or 2 ms away.
    clock.run(pause);
  }
  clock.run(200);
  expect(step()).toBe("4weeks");
});

test("nothing is told while a gesture lasts, however calmly the wheel turns", () => {
  const { zoom, clock, opened, holds } = zoomed("month");
  const told: number[] = [];
  for (let notch = 0; notch < 3; notch++) {
    zoom.by(1.2, { x: 0, y: 0 }, true);
    for (let time = 0; time < 250; time += 10) {
      clock.run(10);
      told.push(holds());
    }
  }
  expect([opened, Math.min(...told)]).toEqual([["4weeks", "3weeks", "2weeks"], 1]);
  clock.run(100);
  expect(holds()).toBe(0);
  // Something else begins: it ends at once, also when nothing changed.
  zoom.by(1.01, { x: 0, y: 0 });
  zoom.end();
  expect(holds()).toBe(0);
});

test("one gesture changes the view at most once, however far it goes on", () => {
  const inwards = zoomed("month");
  inwards.pinch(60, 60);
  inwards.clock.run(500);
  expect(inwards.opened).toEqual(["week"]);
  const outwards = zoomed("week");
  outwards.pinch(1 / 60, 60);
  outwards.clock.run(500);
  expect(outwards.opened).toEqual(["2weeks"]);
  outwards.pinch(1 / 60, 60);
  outwards.clock.run(500);
  expect(outwards.opened).toEqual(["2weeks", "year"]);
});

test("a view that takes long to draw does not make two gestures of one, neither with fingers nor with notches", () => {
  for (const { whole, factor, slow } of [
    { whole: false, factor: 1.05, slow: 300 },
    { whole: true, factor: 1.2, slow: 500 },
  ]) {
    const { zoom, clock, opened, holds } = zoomed("year");
    const go = (steps: number) => {
      for (let at = 0; at < steps; at++) {
        zoom.by(factor, { x: 0, y: 0 }, whole);
        clock.run(16);
      }
    };
    while (opened.length === 0) go(1);
    clock.hang(slow);
    // The new picture stands, and the rest of the movement comes a moment later.
    clock.run(60);
    go(40);
    expect([whole, opened, holds()]).toEqual([whole, ["month"], 1]);
    clock.run(600);
    expect(holds()).toBe(0);
    go(whole ? 1 : 40);
    expect(opened).toEqual(whole ? ["month", "4weeks"] : ["month", "week"]);
  }
});

test("at the limit of the hours a pull past it on letting go opens the next step", () => {
  const { zoom, clock, opened, pinch, size } = zoomed("week");
  pinch(3);
  clock.run(300);
  expect([size() > 150, opened]).toEqual([true, []]);
  pinch(1.1);
  clock.run(300);
  pinch(1.2);
  clock.run(300);
  expect(opened).toEqual(["day"]);
  zoom.end();
});

test("each notch is one step in the band and a fifth in the hours", () => {
  const band = zoomed("month");
  for (const _ of [1, 2]) band.zoom.by(1.2, { x: 0, y: 0 }, true);
  expect(band.step()).toBe("3weeks");
  band.clock.run(400);
  expect(band.step()).toBe("3weeks");
  const hours = zoomed("week");
  hours.zoom.by(1.2, { x: 0, y: 0 }, true);
  hours.clock.run(400);
  expect([hours.step(), Math.round(hours.size() * 10)]).toEqual(["week", 624]);
});

test("the slider's face follows the number of weeks and only leans past the ends", () => {
  const band = bandSteps(SCALE, 700, true);
  expect([2, 3, 4, 6].map((weeks) => placeOfWeeks(weeks, band))).toEqual([2, 3, 4, 5]);
  expect(placeOfWeeks(Math.sqrt(6), band)).toBeCloseTo(2.5, 6);
  expect([placeOfWeeks(60, band), placeOfWeeks(0.1, band)]).toEqual([5.45, 1.55]);
  const now = { room: 700, rowHeight: 175, factor: 1, step: "4weeks" } as const;
  expect(restingStep(band, SCALE, now)).toBe("4weeks");
});

const rolling = () => {
  const clock = manualClock();
  const rolls = createRolls(clock);
  const closed: string[] = [];
  const roll = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 16) {
      rolls.rolled();
      clock.run(16);
    }
  };
  return { clock, rolls, closed, roll, open: (name: string) => rolls.closeOnRoll(() => closed.push(name)) };
};
test("a window that opens while the picture rolls goes along until it stands, and the next movement closes it", () => {
  const { clock, rolls, closed, roll, open } = rolling();
  clock.run(1000);
  // Opened in the middle of a long roll, which takes far more than a moment to end.
  roll(160);
  open("in the middle");
  roll(800);
  // Opened just before the picture begins to move.
  clock.run(1050);
  expect(closed).toEqual([]);
  open("just before");
  clock.run(200);
  roll(480);
  expect(closed).toEqual(["in the middle"]);
  // It hangs for a moment, twice, and goes on: still the same movement.
  for (const hang of [600, 950]) {
    clock.run(hang);
    roll(160);
  }
  expect(closed).toEqual(["in the middle"]);
  open("gone already")();
  clock.run(1050);
  rolls.rolled();
  expect(closed).toEqual(["in the middle", "just before"]);
});

test("a person who begins anew closes what is open with the next movement, and nothing that opens after that", () => {
  const { clock, rolls, closed, roll, open } = rolling();
  open("before");
  clock.run(100);
  rolls.begins();
  expect(closed).toEqual([]);
  open("after");
  roll(600);
  expect(closed).toEqual(["before"]);
  rolls.leaves();
  expect(closed).toEqual(["before", "after"]);
});

test("the wheel says that someone begins anew after a pause, once, and over a small window only when the picture follows", () => {
  const { begun, send } = wheel(() => undefined);
  send(1000, { deltaY: 10 });
  send(140, { deltaY: 10 });
  send(141, { deltaY: 10 });
  // Two fingers that zoom are a movement as well, and go on with the one before.
  send(100, { deltaY: 3, ctrlKey: true });
  send(141, { deltaY: 3, ctrlKey: true });
  expect(begun).toEqual([2000, 2281, 2522]);
  const cover = { scrolls: false };
  send(300, { deltaY: 10 }, cover);
  send(20, { deltaX: 3, deltaY: 10 }, cover);
  expect(begun).toHaveLength(3);
  // Still the same movement, but only now it goes sideways and past the window.
  send(20, { deltaX: 10, deltaY: 3 }, cover);
  send(20, { deltaX: 10 }, cover);
  expect(begun.slice(3)).toEqual([2862]);
});

test("a page that hangs in the middle of a movement makes no new one of its rest, however long it takes", () => {
  const { begun, send } = wheel(() => undefined);
  send(1000, { deltaY: 10 });
  for (const hang of [160, 200, 600, 2000]) {
    send(30, { deltaY: 10 });
    // The browser joins what came meanwhile into one step with the time of the last.
    send(hang, { deltaY: hang }, undefined, true);
  }
  expect(begun).toEqual([2000]);
  // The page works again, so a pause is one.
  send(150, { deltaY: 10 });
  expect(begun).toHaveLength(2);
});

test("a page that is busy with one task after the other lives through a pause, and still makes nothing new of a hang", () => {
  for (const task of [25, 45, 90, 150]) {
    const { begun, send, busy } = wheel(() => undefined);
    send(1000, { deltaY: 10 });
    // The movement goes on, one step after each task, and hangs once.
    for (let steps = 0; steps < 10; steps++) {
      busy(task, task);
      send(0, { deltaY: 10 });
    }
    send(600, { deltaY: 600 }, undefined, true);
    busy(task, task);
    send(0, { deltaY: 10 });
    expect({ task, begun: begun.length }).toEqual({ task, begun: 1 });
    busy(400, task);
    send(0, { deltaY: 10 });
    expect({ task, begun: begun.length }).toEqual({ task, begun: 2 });
  }
});

test("a window also goes along when a busy page shows the movement before it only much later", () => {
  const clock = manualClock();
  const rolls = createRolls(clock);
  const closed: string[] = [];
  clock.run(1000);
  const since = clock.now();
  clock.run(20);
  rolls.closeOnRoll(() => closed.push("card"));
  clock.run(600);
  rolls.rolled(since);
  // It hangs once more on the way.
  clock.run(400);
  rolls.rolled(since);
  expect(closed).toEqual([]);
  clock.run(1001);
  rolls.rolled(clock.now());
  expect(closed).toEqual(["card"]);
});

test("near an edge the picture goes on after a moment, then faster, and starts over when the pointer turns", () => {
  const edge = createEdgeSteps(WEEK_PACE);
  const times: number[] = [];
  for (let time = 0; time < 2400; time += 10) if (edge.due(1, time)) times.push(time);
  expect(times.slice(0, 7)).toEqual([440, 830, 1220, 1610, 1830, 2050, 2270]);
  expect([edge.due(-1, 2400), edge.due(-1, 2800), edge.due(-1, 2840), edge.due(0, 2850)]).toEqual([false, false, true, false]);
  expect([edgeOf(10, 0, 500, 26), edgeOf(250, 0, 500, 26), edgeOf(490, 0, 500, 26)]).toEqual([-1, 0, 1]);
  expect([edgeScroll(250, 0, 500, 16), edgeScroll(490, 0, 500, 16) > 0, edgeScroll(-300, 0, 500, 400)]).toEqual([0, true, -32]);
});

test("a jump ends a pinch: what still comes of it does nothing until its steps pause, and a notch counts at once", () => {
  const { zoom, clock, pinch, step, size, holds } = zoomed("week");
  pinch(1.3);
  zoom.drop();
  const stood = size();
  expect([stood > 60, holds()]).toEqual([true, 0]);
  pinch(1.3);
  expect([size(), holds()]).toEqual([stood, 0]);
  // a second jump in the middle of what is left changes nothing about that
  zoom.drop();
  pinch(1.3);
  expect(size()).toBe(stood);
  zoom.by(1.2, { x: 0, y: 0 }, true);
  clock.run(16);
  expect(size()).toBeCloseTo(stood * 1.2);
  zoom.drop();
  clock.run(250);
  pinch(0.8);
  clock.run(250);
  expect([size() < stood * 1.1, holds(), step()]).toEqual([true, 0, "week"]);
});

test("a jump ends a roll of the trackpad: the rest of it is held back, and a new one or a notch counts at once", () => {
  const rolled: number[] = [];
  let takes = false;
  const band = wheel(() => ({ rolls: (by) => rolled.push(by) > 0 && takes }));
  for (const deltaY of [4, 12, 30]) expect(band.send(8, { deltaY })).toBe(false);
  band.drop();
  for (const deltaY of [28, 20, 12, 6, 3]) expect(band.send(8, { deltaY })).toBe(true);
  expect(rolled).toEqual([4, 12, 30]);
  // the fingers begin anew while the last one rolls out, then to the side, then after a pause
  expect(band.send(8, { deltaY: 30 })).toBe(false);
  band.drop();
  expect(band.send(8, { deltaY: 28 })).toBe(true);
  expect(band.send(8, { deltaX: 20 })).toBe(false);
  band.drop();
  expect(band.send(200, { deltaY: 5 })).toBe(false);
  band.drop();
  expect(band.send(200, { deltaY: 100, wheelDeltaY: -120 })).toBe(false);
  band.drop();
  expect(band.send(20, { deltaY: 100, wheelDeltaY: -120 })).toBe(false);
  expect(rolled).toEqual([4, 12, 30, 30, 5, 100, 100]);
  // the view has rolled by itself, so the browser must not do it again
  takes = true;
  expect(band.send(200, { deltaY: 5 })).toBe(true);
});

/**
 * Every jump ends whatever moves the calendar (`Calendar.begin`): a hand says how in `calendar.moves`, and a glide ends in
 * its view. This list names all that can set it in motion. What stands here for the first time has to end with a jump as
 * well, with a case in `hours-jumps.browser.test.ts` or `year-list-phone-jumps.browser.test.ts` that shows it.
 */
test("nothing new moves the calendar without a jump that ends it", async () => {
  const moves =
    /\b(create(?:Glide|Swipe|Zoom|Wheel|Brake)|watchFingers|calendar\.moves)\(|(?:addEventListener\(|listen\(scroller, |on\()"(touchstart|gesturestart|wheel|pointermove)"|(onPointerMove|behavior: "smooth")/g;
  const found: Record<string, string[]> = {};
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(import.meta.dir)) {
    if (file.includes(".test.")) continue;
    const code = await Bun.file(`${import.meta.dir}/${file}`).text();
    const all = [...code.matchAll(moves)].map(([, made, heard, other]) => made ?? heard ?? other!);
    if (all.length > 0) found[file] = all.sort();
  }
  expect(found).toEqual({
    "TimeCalendar.tsx": ["calendar.moves", "calendar.moves", "createWheel", "createZoom", "gesturestart", "watchFingers", "wheel"],
    "band.ts": ['behavior: "smooth"', "createBrake", "createGlide", "createGlide", "touchstart", "wheel"],
    "brake.ts": ["touchstart", "wheel"],
    "carry.ts": ["calendar.moves", "pointermove"],
    // only learns there that a press ended
    "create-window.tsx": ["pointermove"],
    "fingers.ts": ["touchstart"],
    "hour-pages.ts": ["createBrake", "createGlide", "createGlide", "createSwipe", "touchstart"],
    "keys.ts": ["pointermove"],
    // only stands below the pointer
    "plus.ts": ["pointermove"],
    "press.ts": ["pointermove"],
    "slider.tsx": ["calendar.moves", "onPointerMove"],
    "views/hours.tsx": ["calendar.moves", "calendar.moves", "pointermove"],
    "views/list.tsx": ["calendar.moves", "createBrake", "createGlide"],
    "views/phone.tsx": ["calendar.moves", "touchstart"],
    "views/weeks.tsx": ["calendar.moves", "touchstart"],
    "views/year.tsx": ["calendar.moves"],
    "year-pages.ts": ["createBrake", "createGlide", "createGlide", "createSwipe", "touchstart"],
  });
});
