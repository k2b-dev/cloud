import type { Page } from "playwright";
import type { Gear, Kind, Obstacle, Round } from "../../packages/cloud/src/maintenance-game/rules";

// The mini game in a real browser, for the tests of the pages that offer it: frames advance only when the test steps
// them and chance is seeded, so every round plays the same way on every run.

type Waiting = { frames: number; timers: number; sounds: number };

/**
 * Runs before the page (`context.addInitScript`): pins the clock to `at`, seeds chance, holds every animation frame for
 * `step`, and counts what still waits. `known` is what the browser remembers of the controls: 7 is somebody who has
 * played before, so no lesson holds a move back. A timer of `hold` milliseconds waits for `releaseTimer`.
 */
export const pinGame = ({ at, known, hold }: { at: number; known: number; hold?: number }) => {
  const realNow = Date.now.bind(Date);
  const offset = at - realNow(); // real clock: the page's distance to the pinned instant
  Date.now = () => realNow() + offset; // real clock: flows from the pinned instant
  let seed = 7;
  Math.random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return (seed - 1) / 2_147_483_646;
  };
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  let time = 1_000;
  performance.now = () => time;
  window.requestAnimationFrame = (callback) => {
    frames.set(++id, callback);
    return id;
  };
  window.cancelAnimationFrame = (handle) => {
    frames.delete(handle);
  };
  const timers = new Set<number>();
  const realSetTimeout = window.setTimeout.bind(window);
  const realClearTimeout = window.clearTimeout.bind(window);
  Reflect.set(window, "setTimeout", (handler: (...rest: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    if (hold !== undefined && ms === hold) {
      Reflect.set(window, "__releaseTimer", handler);
      return 0;
    }
    const timer = realSetTimeout(() => {
      timers.delete(timer);
      handler(...rest);
    }, ms);
    timers.add(timer);
    return timer;
  });
  Reflect.set(window, "clearTimeout", (timer?: number) => {
    if (timer !== undefined) timers.delete(timer);
    realClearTimeout(timer);
  });
  const sounds: AudioContext[] = [];
  const RealAudio = window.AudioContext;
  window.AudioContext = class extends RealAudio {
    constructor(options?: AudioContextOptions) {
      super(options);
      sounds.push(this);
    }
  };
  // An empty page, such as the one before this in the history, has no storage.
  if (known && location.origin !== "null") localStorage.setItem("k2b-mini-game-state", JSON.stringify({ known }));
  Reflect.set(window, "__stepFrames", (count: number) => {
    for (let i = 0; i < count; i++) {
      time += 1000 / 60;
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(time);
    }
  });
  Reflect.set(window, "__waiting", () => ({
    frames: frames.size,
    timers: timers.size,
    sounds: sounds.filter((sound) => sound.state !== "closed").length,
  }));
};

/** Draws the next `count` frames, 60 for a second. */
export const step = (page: Page, count: number): Promise<void> => page.evaluate((n) => Reflect.get(window, "__stepFrames")(n), count);
/** Waits for something in the page in real time; Playwright's own polling would wait for a frame that only `step` draws. */
const polling = { polling: 50 };
/** The page's own transitions have ended; they run in real time while the game's frames are stepped. */
export const faded = (page: Page) =>
  page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every(
          (run) => run.timeline !== document.timeline || run.playState !== "running" || run.effect?.getTiming().iterations === Infinity,
        ),
    undefined,
    polling,
  );
/** Nothing of the game waits any more: no frame, no sound, and as many timers as `before`. */
export const quiet = (page: Page, before: Waiting) =>
  page.waitForFunction(
    (before) => {
      const now = Reflect.get(window, "__waiting")();
      return now.frames === before.frames && now.sounds === before.sounds && now.timers === before.timers;
    },
    before,
    polling,
  );
/** What still waits to run in the page. */
export const waiting = (page: Page): Promise<Waiting> => page.evaluate(() => Reflect.get(window, "__waiting")());
export const releaseTimer = (page: Page): Promise<void> => page.evaluate(() => Reflect.get(window, "__releaseTimer")());

export const mode = (page: Page): Promise<string> =>
  page.evaluate(() => document.querySelector<HTMLElement>(".mini-game")?.dataset.mode ?? "closed");
export const playing = (page: Page): Promise<void> => page.locator('.mini-game[data-mode="run"]').waitFor();
export const inviting = (page: Page): Promise<boolean> => page.locator(".mini-game-start").isVisible();
/** What a screen reader hears last. */
export const said = (page: Page): Promise<string | null> => page.locator(".mini-game-sr").textContent();

/** Lets the robot drive on alone until it falls. */
export const playUntilOver = async (page: Page): Promise<void> => {
  for (let frames = 0; frames < 3_600; frames += 30) {
    await step(page, 30);
    if ((await mode(page)) === "over") return;
  }
  throw new Error("The round did not end without input.");
};

/** Which moves the glance at the controls has crossed off because they were made: change lane, jump, duck. */
export const made = (page: Page): Promise<boolean[]> =>
  page.locator(".mini-game-help > div").evaluateAll((ways) => ways.map((way) => way.classList.contains("mini-game-made")));

/**
 * Which words and buttons on the screen cover each other, the page's title and everything of the game: none should. Asks
 * for the place of the words themselves, since the box of a title is as wide as the page. Wait for `faded` before.
 */
export const covered = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const parts = [
      "h1",
      ".ended .btn",
      ".mini-game-score",
      ".mini-game-task",
      ".mini-game-exit",
      ".mini-game-sound",
      ".mini-game-ask",
      ".mini-game-help > div",
      ".mini-game-result > span",
      ".mini-game-result > b",
      ".mini-game-result > dl",
      ".mini-game-again",
    ].flatMap((name) => [...document.querySelectorAll<HTMLElement>(name)].map((element) => ({ name, element })));
    const seen = parts.flatMap(({ name, element }) => {
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
      const range = document.createRange();
      range.selectNodeContents(element);
      const box = (element.matches("button, .btn") ? element : range).getBoundingClientRect();
      return box.width && box.height ? [{ name, box }] : [];
    });
    return seen.flatMap(({ name, box: a }, i) =>
      seen
        .slice(i + 1)
        .filter(({ box: b }) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
        .map((other) => `${name} and ${other.name}`),
    );
  });

/** A stroke of a finger from the middle of the road. */
export const swipe = (page: Page, dx: number, dy: number): Promise<void> =>
  page.locator(".mini-game canvas").evaluate(
    (canvas, [dx, dy]) => {
      const box = canvas.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const send = (type: string, clientX: number, clientY: number) =>
        canvas.dispatchEvent(
          new PointerEvent(type, {
            clientX,
            clientY,
            pointerId: 1,
            pointerType: "touch",
            isPrimary: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      send("pointerdown", x, y);
      send("pointermove", x + dx, y + dy);
      send("pointerup", x + dx, y + dy);
    },
    [dx, dy] as const,
  );

/**
 * Bundles the game like the gateway does and leaves the current round in the page as `__round`, so a test can put
 * something on the road. The game itself is the one that ships.
 */
export const gameWithRound = async (): Promise<string> => {
  const source = new URL("../../packages/cloud/src/maintenance-game/", import.meta.url).pathname;
  const built = await Bun.build({
    entrypoints: [`${source}entry.ts`],
    target: "browser",
    format: "iife",
    minify: true,
    env: "disable",
    plugins: [
      {
        name: "round-in-the-page",
        setup(build) {
          build.onResolve({ filter: /^\.\/rules$/ }, ({ importer }) =>
            importer.endsWith("/game.ts") ? { path: "rules", namespace: "watched" } : undefined,
          );
          build.onLoad({ filter: /.*/, namespace: "watched" }, () => ({
            loader: "ts",
            contents: `import { rules as real } from ${JSON.stringify(`${source}rules.ts`)};
export * from ${JSON.stringify(`${source}rules.ts`)};
export const rules = (...options) => {
  const round = real(...options);
  Reflect.set(window, "__round", round);
  return round;
};`,
          }));
        },
      },
    ],
  });
  const [script] = built.outputs;
  if (!built.success || !script) throw new AggregateError(built.logs, "Could not bundle the game.");
  return script.text();
};

/** What a test sees of the round. `near` is the thing it has put on the road last. */
type Seen = Pick<Round["r"], "y" | "vy" | "watch" | "umbrella" | "snow" | "horn" | "hat" | "ball"> & {
  speed: number;
  score: number;
  near: Pick<Obstacle, "fled" | "stuck" | "duck" | "gone"> | null;
};
/** Runs before the page and needs `gameWithRound`: the road stays free, apart from what the test puts on it. */
export const freeRoad = () => {
  const round = (): Round => Reflect.get(window, "__round");
  const own = new WeakSet<object>();
  let near: Obstacle | null = null;
  const clear = <T extends { d: number }>(list: T[], to: number) => {
    for (let i = list.length; i--; ) {
      const thing = list[i];
      if (thing && thing.d < to && !own.has(thing)) list.splice(i, 1);
    }
  };
  Reflect.set(window, "__road", {
    drive(count: number) {
      for (let i = 0; i < count; i++) {
        const { r, things, gaps, gifts, finds } = round();
        clear(things, r.d + r.v * 1.6);
        clear(gaps, r.d + r.v * 1.6);
        clear(gifts, Infinity);
        clear(finds, Infinity);
        Reflect.get(window, "__stepFrames")(1);
      }
    },
    find(kind: Gear) {
      const { r, finds } = round();
      const find = { d: r.d + r.v * 0.4, lane: r.lane, x: r.x, y: 0.62, kind, got: false };
      own.add(find);
      finds.push(find);
    },
    block(kind: Exclude<Kind, "g">, seconds: number) {
      const { r, things } = round();
      near = { d: r.d + r.v * seconds, lane: r.lane, x: r.x, kind, tip: 0, seen: -9, done: false, gone: 0, way: 0 };
      own.add(near);
      things.push(near);
      things.sort((a, b) => a.d - b.d);
    },
    look: (): Seen => {
      const { r, speed, score } = round();
      const { y, vy, watch, umbrella, snow, horn, hat, ball } = r;
      return { y, vy, watch, umbrella, snow, horn, hat, ball, speed: speed(), score, near };
    },
  });
};
/** Drives `count` frames on the free road. */
export const drive = (page: Page, count: number): Promise<void> => page.evaluate((n) => Reflect.get(window, "__road").drive(n), count);
/** Puts something to collect right in front of the robot. */
export const putFind = (page: Page, kind: Gear): Promise<void> => page.evaluate((k) => Reflect.get(window, "__road").find(k), kind);
/** Puts something in the robot's way, so many seconds ahead. */
export const putBlock = (page: Page, kind: Exclude<Kind, "g">, seconds: number): Promise<void> =>
  page.evaluate(([k, s]) => Reflect.get(window, "__road").block(k, s), [kind, seconds] as const);
export const look = (page: Page): Promise<Seen> => page.evaluate(() => Reflect.get(window, "__road").look());
