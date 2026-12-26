import { afterAll, beforeAll, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../packages/ui/test/browser";
import {
  covered,
  drive,
  faded,
  freeRoad,
  gameWithRound,
  inviting,
  look,
  made,
  mode,
  pinGame,
  playing,
  playUntilOver,
  putBlock,
  putFind,
  quiet,
  releaseTimer,
  said,
  step,
  swipe,
  waiting,
} from "../../../../../tests/fixtures/mini-game";
import { APP_LONG_AFTER_MS, type MaintenancePageModel, renderMaintenancePage } from "./maintenance-page";
import { GAME_SCRIPT_PATH, gameScriptAnswer } from "./maintenance-scripts";
import { contentSecurityPolicy } from "./unavailable-answer";

// The mini game on the gateway's maintenance page, in a real engine under the page's own CSP. Frames advance only when
// the test steps them, and chance is seeded, so every round plays the same way on every run.
setDefaultTimeout(60_000);

const NOW = Date.parse("2026-11-16T13:58:00+01:00");
const model: MaintenancePageModel = {
  locale: "de",
  cloud: { name: "Musterverein Cloud" },
  timeZone: "Europe/Berlin",
  statusPath: "/_cloud/gateway/status",
  kind: "cloud",
  message: "Wir spielen Version 2.4 ein. Danach ist alles wie vorher.",
  until: Date.parse("2026-11-16T14:30:00+01:00"),
};
const RUNNING = { maintenance: { active: true, until: "2026-11-16T13:30:00.000Z" } };
const SHOTS = process.env.CLOUD_MAINTENANCE_SHOTS;

let status: unknown = RUNNING;
/** The gateway was updated and knows another checksum, so the page's address is gone. */
let replaced = false;
let asked: string[] = [];
const server = Bun.serve({
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/_cloud/gateway/status") return Response.json(status);
    if (url.pathname === "/favicon.ico") return new Response(null, { status: 204 });
    asked.push(url.pathname);
    if (url.pathname === GAME_SCRIPT_PATH) {
      if (replaced) url.pathname = "/_cloud/gateway/game-0123456789abcdef.js";
      return gameScriptAnswer(request, url);
    }
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const locale = url.searchParams.get("lang") === "en" ? "en" : "de";
    const page: MaintenancePageModel =
      url.pathname === "/app" || url.pathname === "/failed"
        ? {
            ...model,
            locale,
            kind: "app",
            app: { id: "mail", name: "Mail" },
            reason: "unavailable",
            ...(url.pathname === "/failed" ? { requestFailure: "failed", homeHref: "/" } : {}),
          }
        : { ...model, locale };
    // The page prints times, so the server renders it at the pinned instant too.
    setSystemTime(new Date(NOW));
    const html = renderMaintenancePage(page, { nonce });
    setSystemTime();
    return new Response(html, {
      status: 503,
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": contentSecurityPolicy(nonce) },
    });
  },
});
const pages = () => asked.filter((path) => path !== GAME_SCRIPT_PATH).length;

let browser: Browser;
beforeAll(async () => {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server.stop(true);
});

type Options = {
  path?: string;
  calm?: boolean;
  touch?: boolean;
  width?: number;
  height?: number;
  known?: number;
  /** One more script before the page. */
  ready?: () => void;
};
const open = async ({ path = "/", calm = false, touch = false, width = 1440, height = 900, known = 7, ready }: Options = {}) => {
  status = RUNNING;
  replaced = false;
  asked = [];
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: "light",
    reducedMotion: calm ? "reduce" : "no-preference",
    hasTouch: touch,
  });
  await context.addInitScript(pinGame, { at: NOW, known, hold: APP_LONG_AFTER_MS });
  if (ready) await context.addInitScript(ready);
  const page = await context.newPage();
  const errors = pageErrors(page);
  await page.goto(new URL(path, server.url).href);
  return { page, errors, close: () => context.close() };
};
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
const updateDone = (page: Page) => {
  status = { maintenance: null };
  return page.evaluate(() => dispatchEvent(new Event("online")));
};

test("a failed request renders a static, readable page without recovery requests", async () => {
  for (const width of [390, 1280])
    for (const colorScheme of ["light", "dark"] as const) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme });
      const page = await context.newPage();
      const errors = pageErrors(page);
      const requests: string[] = [];
      page.on("request", (req) => requests.push(new URL(req.url()).pathname));
      try {
        await page.goto(new URL("/failed", server.url).href);
        await page.getByRole("heading", { name: "Anfrage fehlgeschlagen" }).waitFor({ state: "visible" });
        expect(await page.getByRole("link", { name: "Zur Startseite" }).getAttribute("href")).toBe("/");
        expect(await page.locator("script").count()).toBe(0);
        expect(await page.locator(".mini-game-invitation").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(requests).toEqual(["/failed"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
});

test("the robot waits on its button; nothing of the game is loaded and nothing runs before somebody starts it", async () => {
  for (const calm of [false, true]) {
    const { page, errors, close } = await open({ calm });
    try {
      expect(await inviting(page)).toBe(true);
      expect(asked).toEqual(["/"]);
      expect(await waiting(page)).toMatchObject({ frames: 0, sounds: 0 });
      expect(await page.locator("canvas").count()).toBe(0);
      expect(
        await page
          .locator(".mini-game-robot")
          .evaluate((robot) => robot.getAnimations({ subtree: true }).filter((run) => run.timeline === document.timeline).length),
      ).toBe(0);
      await page.keyboard.press(" ");
      await playing(page);
      expect(asked).toEqual(["/", GAME_SCRIPT_PATH]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }
});

test("with the keyboard: Space starts, the round ends in a fall, Space starts the next one, Escape leaves", async () => {
  const { page, errors, close } = await open();
  try {
    await page.keyboard.press(" ");
    await playing(page);
    expect(await said(page)).toContain("Leertaste springt");
    expect(await inviting(page)).toBe(false);
    await step(page, 90);
    expect(await made(page)).toEqual([false, false, false]);
    for (const key of ["ArrowLeft", " ", "ArrowDown"]) {
      await page.keyboard.press(key);
      await step(page, 10);
    }
    expect(await made(page)).toEqual([true, true, true]);
    await playUntilOver(page);
    expect(await said(page)).toMatch(/^Runde vorbei: \d+ Punkte\. Neuer Rekord\. Strecke .+ Nochmal$/);
    await step(page, 60);
    await page.keyboard.press(" ");
    await playing(page);
    expect(await said(page)).toBe("Neue Runde. Escape beendet sie.");
    await page.keyboard.press("Escape");
    await step(page, 60);
    expect(await mode(page)).toBe("closed");
    // The way back is where the person was: Space starts the next round at once.
    expect(await page.evaluate(() => document.activeElement?.classList.contains("mini-game-start"))).toBe(true);
    await page.keyboard.press(" ");
    await playing(page);
    // The record stays in this browser: the next round knows it, and only the page and the game were ever asked for.
    await step(page, 1);
    expect(await page.locator(".mini-game-score").textContent()).toContain("Rekord ");
    expect(await page.evaluate(() => Number(localStorage.getItem("k2b-mini-game-record")))).toBeGreaterThan(0);
    expect([...new Set(asked)]).toEqual(["/", GAME_SCRIPT_PATH]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("with the mouse: the robot and the maintenance symbol start a round, a button leaves it", async () => {
  const { page, errors, close } = await open();
  try {
    for (const start of [page.locator(".mini-game-robot"), page.locator("[data-play]")]) {
      await start.click();
      await playing(page);
      await step(page, 90);
      await page.mouse.click(720, 600);
      await step(page, 2);
      expect((await made(page))[1]).toBe(true);
      await page.getByRole("button", { name: "Spiel beenden" }).click();
      await step(page, 60);
      expect(await mode(page)).toBe("closed");
      expect(await inviting(page)).toBe(true);
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("with a finger: a tap starts and jumps, a stroke changes the lane or ducks", async () => {
  const { page, errors, close } = await open({ touch: true, width: 390, height: 844 });
  try {
    await page.locator(".mini-game-start").tap();
    await playing(page);
    await step(page, 90);
    await swipe(page, 60, 0);
    await step(page, 10);
    expect(await made(page)).toEqual([true, false, false]);
    await page.touchscreen.tap(195, 500);
    await step(page, 60);
    expect(await made(page)).toEqual([true, true, false]);
    await swipe(page, 0, 60);
    await step(page, 2);
    expect(await made(page)).toEqual([true, true, true]);
    await page.getByRole("button", { name: "Spiel beenden" }).tap();
    await step(page, 60);
    expect(await mode(page)).toBe("closed");
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("sound stays off until somebody turns it on", async () => {
  const { page, errors, close } = await open();
  try {
    await page.keyboard.press(" ");
    await playing(page);
    await step(page, 60);
    const sound = page.getByRole("button", { name: "Ton", exact: true });
    expect(await sound.getAttribute("aria-pressed")).toBe("false");
    expect((await waiting(page)).sounds).toBe(0);
    await page.keyboard.press("m");
    expect(await sound.getAttribute("aria-pressed")).toBe("true");
    expect((await waiting(page)).sounds).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("the round pauses when the window or the tab loses the person, and goes on where it was", async () => {
  const { page, errors, close } = await open();
  try {
    await page.keyboard.press(" ");
    await playing(page);
    await step(page, 120);
    const score = () => page.locator(".mini-game-score b").textContent();
    for (const away of ["blur", "hidden"]) {
      await page.evaluate((away) => {
        if (away === "blur") return dispatchEvent(new Event("blur"));
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        return Object.defineProperty(document, "hidden", { configurable: true, value: false });
      }, away);
      expect(await mode(page)).toBe("pause");
      const before = await score();
      await step(page, 120);
      expect(await score()).toBe(before);
      await page.getByRole("button", { name: "Weiterspielen" }).click();
      expect(await mode(page)).toBe("run");
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("ten rounds in a row leave nothing behind: no frame, no timer, no sound, no style", async () => {
  const { page, errors, close } = await open();
  try {
    const before = await waiting(page);
    const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
    const size = await nodes();
    for (let round = 0; round < 10; round++) {
      await page.keyboard.press(" ");
      await playing(page);
      if (!round) await page.keyboard.press("m");
      await step(page, 20);
      await page.keyboard.press("Escape");
      await step(page, 60);
      expect(await mode(page)).toBe("closed");
    }
    // Turning the sound off takes a moment, then only the page's own timers are left, as before the first round.
    await quiet(page, before);
    expect(await nodes()).toBe(size);
    expect(
      await page.evaluate(() => ({
        sheets: document.adoptedStyleSheets.length,
        run: document.documentElement.dataset.miniGame,
        sky: document.documentElement.dataset.miniGameSky,
      })),
    ).toEqual({ sheets: 0, run: undefined, sky: undefined });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("a game that cannot load is said and offered again; the page works on", async () => {
  const { page, errors, close } = await open();
  try {
    replaced = true;
    await page.keyboard.press(" ");
    await page.getByText("Das Mini-Spiel konnte nicht geladen werden. Versuch es noch einmal.").waitFor();
    expect(await inviting(page)).toBe(true);
    expect(await page.locator(".mini-game-start").getAttribute("aria-busy")).toBeNull();
    expect(await page.locator("h1").textContent()).toBe("Wartungsmodus aktiv");
    replaced = false;
    await page.keyboard.press(" ");
    await playing(page);
    expect(pages()).toBe(1);
    // The browser itself reports the missing file; nothing else went wrong.
    expect(errors.filter((error) => !error.includes("404"))).toEqual([]);
  } finally {
    await close();
  }
});

// Everything the robot finds on the road and that does something, collected and used as in a round.
type Seen = Awaited<ReturnType<typeof look>>;
const FINDS: {
  kind: "watch" | "umbrella" | "snow" | "horn" | "hat";
  de: string;
  en: string;
  /** Uses it and checks what it does. */
  use: (page: Page, found: Seen) => Promise<void>;
}[] = [
  {
    kind: "watch",
    de: "Taschenuhr: alles läuft langsamer",
    en: "Pocket watch: everything slows down",
    use: async (page) => {
      await drive(page, 30);
      expect((await look(page)).speed).toBeCloseTo(0.55, 2);
    },
  },
  {
    kind: "umbrella",
    de: "Regenschirm: gleiten und in der Luft weiterspringen",
    en: "Umbrella: glide, and keep jumping in the air",
    use: async (page) => {
      await page.keyboard.press(" ");
      await drive(page, 45);
      const gliding = await look(page);
      expect(gliding.y).toBeGreaterThan(0);
      expect(gliding.vy).toBeGreaterThanOrEqual(-1.5);
      await page.keyboard.press(" ");
      await drive(page, 6);
      const again = await look(page);
      expect(again.vy).toBeGreaterThan(0);
      expect(again.y).toBeGreaterThan(gliding.y);
      await drive(page, 24);
    },
  },
  {
    kind: "snow",
    de: "Schneeball: rollt über alles, was im Weg steht",
    en: "Snowball: rolls over everything in the way",
    use: async (page, found) => {
      await putBlock(page, "h", 0.7);
      await drive(page, 60);
      const after = await look(page);
      expect(after.near?.stuck).toBe(true);
      expect(after.ball).toBe(1);
      expect(after.score).toBeGreaterThan(found.score);
    },
  },
  {
    kind: "horn",
    de: "Hupe: bei drei Sprüngen laufen die Absperrungen davon",
    en: "Horn: for three jumps the barriers run away",
    use: async (page, found) => {
      expect(found.horn).toBe(3);
      await putBlock(page, "h", 1);
      await page.keyboard.press(" ");
      await drive(page, 12);
      const after = await look(page);
      expect(after.horn).toBe(2);
      expect(after.near?.fled).toBe(true);
    },
  },
  {
    kind: "hat",
    de: "Zauberhut: aus Hindernissen werden Quietscheenten",
    en: "Magic hat: turns obstacles into rubber ducks",
    use: async (page) => {
      await putBlock(page, "h", 1);
      await drive(page, 30);
      const waiting = await look(page);
      expect(waiting.near?.duck).toBeGreaterThan(0);
      expect(waiting.near?.gone).toBe(0);
    },
  },
];
let watched = "";
for (const [lang, width, height] of [
  ["de", 1440, 900],
  ["en", 390, 844],
] as const)
  for (const { kind, use, ...words } of FINDS)
    test(`${words.en.split(":")[0]} at ${width} px in ${lang}: found, named, used up, and left in the middle without a trace`, async () => {
      watched ||= await gameWithRound();
      const { page, errors, close } = await open({ path: `/?lang=${lang}`, width, height, touch: width === 390, ready: freeRoad });
      try {
        await page.route(`**${GAME_SCRIPT_PATH}`, (route) => route.fulfill({ contentType: "text/javascript", body: watched }));
        const before = await waiting(page);
        const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
        const size = await nodes();
        const find = async () => {
          await page.keyboard.press(" ");
          await playing(page);
          await page.keyboard.press("m");
          await drive(page, 150);
          expect((await look(page))[kind]).toBe(0);
          await putFind(page, kind);
          await drive(page, 45);
          const found = await look(page);
          expect(found[kind]).toBeGreaterThan(0);
          expect(await said(page)).toBe(words[lang]);
          return found;
        };
        const found = await find();
        await faded(page);
        await shot(page, `find-${kind}-${width}-${lang}`);
        await use(page, found);
        await shot(page, `find-${kind}-${width}-${lang}-used`);
        // It ends: the horn after its third jump, everything else by itself. The round goes on without it.
        for (let time = 0; time < 20 && (await look(page))[kind] > 0; time++) {
          if (kind === "horn") await page.keyboard.press(" ");
          await drive(page, 60);
        }
        const after = await look(page);
        expect(after[kind]).toBe(0);
        await drive(page, 90);
        expect((await look(page)).speed).toBe(1);
        expect(await mode(page)).toBe("run");
        await page.keyboard.press("Escape");
        await step(page, 60);
        await quiet(page, before);
        // Once more, and now somebody leaves while it still works.
        await page.keyboard.press(" ");
        await playing(page);
        await drive(page, 60);
        await putFind(page, kind);
        await drive(page, 45);
        expect((await look(page))[kind]).toBeGreaterThan(0);
        await page.keyboard.press("Escape");
        await step(page, 60);
        expect(await mode(page)).toBe("closed");
        await quiet(page, before);
        expect(await nodes()).toBe(size);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });

test("an app page offers the game only once the restart takes longer than usual", async () => {
  const { page, errors, close } = await open({ path: "/app" });
  try {
    expect(await inviting(page)).toBe(false);
    await page.keyboard.press(" ");
    expect(asked).toEqual(["/app"]);
    await releaseTimer(page);
    expect(await inviting(page)).toBe(true);
    expect(await page.locator("h1").textContent()).toBe("Mail ist gerade nicht erreichbar");
    expect(await page.locator(".when").textContent()).toContain("Dauert länger");
    await page.keyboard.press(" ");
    await playing(page);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("an end during a round waits for the round or for „Weiter“ before the page reloads", async () => {
  const { page, errors, close } = await open();
  try {
    await page.keyboard.press(" ");
    await playing(page);
    await step(page, 90);
    await updateDone(page);
    await page.getByRole("button", { name: "Weiter", exact: true }).waitFor();
    expect(await page.locator("h1").textContent()).toBe("Wartung beendet");
    expect(await page.locator("#a").textContent()).toContain("Wartung beendet");
    await step(page, 30);
    expect(await mode(page)).toBe("run");
    await shot(page, "ended-1440");
    await playUntilOver(page);
    await step(page, 120);
    expect(await page.locator(".mini-game-above").textContent()).toBe("Aktualisierung fertig");
    expect(pages()).toBe(1);
    status = RUNNING;
    let reloaded = page.waitForEvent("load");
    await page.keyboard.press(" ");
    await reloaded;
    expect(pages()).toBe(2);

    // The same end, left with „Weiter“ in the middle of a round.
    await page.keyboard.press(" ");
    await playing(page);
    await updateDone(page);
    status = { maintenance: null };
    reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Weiter", exact: true }).click();
    await reloaded;
    expect(pages()).toBe(3);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("an end while nobody plays reloads as before", async () => {
  const { page, errors, close } = await open();
  try {
    const reloaded = page.waitForEvent("load");
    await updateDone(page);
    await reloaded;
    expect(pages()).toBe(2);
    expect(asked).not.toContain(GAME_SCRIPT_PATH);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

test("reduced motion: the start stays an offer, the world stands at once, and leaving takes no way back", async () => {
  const { page, errors, close } = await open({ calm: true });
  try {
    await page.keyboard.press(" ");
    await playing(page);
    await step(page, 2);
    // The corner of the sky is painted from the first frame; otherwise the world unrolls to it.
    const corner = () =>
      page
        .locator(".mini-game canvas")
        .evaluate((canvas) => (canvas as HTMLCanvasElement).getContext("2d")?.getImageData(2, 2, 1, 1).data[3] ?? 0);
    expect(await corner()).toBe(255);
    await page.keyboard.press("Escape");
    expect(await mode(page)).toBe("closed");
    expect(await inviting(page)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 390],
  [390, 480],
  [390, 400],
  [320, 568],
] as const)
  for (const lang of ["de", "en"])
    test(`the page and the round fit ${width} × ${height} in ${lang}`, async () => {
      const { page, errors, close } = await open({ path: `/?lang=${lang}`, width, height, touch: width !== 1440 });
      try {
        /** Where an element's words stand, since the title's own box is as wide as the page; a drawing has only its box. */
        const box = (selector: string) =>
          // settled: the callers wait for `faded`, and only `step` draws a frame of the game.
          page
            .locator(selector)
            .first()
            .evaluate((element) => {
              const range = document.createRange();
              range.selectNodeContents(element);
              const { left, top, right, bottom } = (element.textContent?.trim() ? range : element).getBoundingClientRect();
              return { left, top, right, bottom };
            });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        // The robot never stands on the page's words.
        expect((await box(".mini-game-robot")).top).toBeGreaterThanOrEqual((await box(".live")).bottom);
        await shot(page, `wait-${width}x${height}-${lang}`);
        await page.locator(".mini-game-start").click();
        await playing(page);
        await step(page, 120);
        await faded(page);
        for (const selector of ["h1", ".mini-game-score", ".mini-game-exit"]) {
          const at = await box(selector);
          expect(at.left).toBeGreaterThanOrEqual(0);
          expect(at.top).toBeGreaterThanOrEqual(0);
          expect(at.right).toBeLessThanOrEqual(width);
          expect(at.bottom).toBeLessThanOrEqual(height);
        }
        expect(await covered(page)).toEqual([]);
        await page.locator(".mini-game-task").waitFor();
        await shot(page, `run-${width}x${height}-${lang}`);
        await page.evaluate(() => dispatchEvent(new Event("blur")));
        await step(page, 3);
        await faded(page);
        expect(await covered(page)).toEqual([]);
        await shot(page, `pause-${width}x${height}-${lang}`);
        await page.locator(".mini-game-again").click();
        await playing(page);
        // „Maintenance finished · Continue“ takes the title's place, between the score and the buttons.
        await updateDone(page);
        await page.locator(".ended").waitFor();
        await step(page, 10);
        await faded(page);
        expect(await covered(page)).toEqual([]);
        expect((await box(".ended .btn")).right).toBeLessThanOrEqual(width);
        await shot(page, `ended-${width}x${height}-${lang}`);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    });
