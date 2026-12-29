import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, hoverInPlace, launchBrowser, pageErrors, settled, waitInPageAsync } from "../../test/browser";
import { quickBars } from "../../test/lightbox-states";
import { pdfFixture } from "../../test/pdf-fixture";
import { toneFixture } from "../../test/tone-fixture";

// #6893: two fingers zoom the file in the viewer, and nowhere in it the page of the browser. No test engine makes a real
// pinch on a trackpad, and only Chromium takes real fingers, so the events are made by hand as the browsers send them;
// a wheel with Ctrl and the fingers in Chromium are real ones where a test says so.
const ui = resolve(import.meta.dir, "../..");
const v2Css = readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const fullCss = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const origin = "http://k2-lightbox-gestures.test/";
const entry = resolve(import.meta.dir, "lightbox-gestures.fixture.ts");
const result = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal, Show } from "solid-js";
    import { createComponent, render } from "solid-js/web";
    import { Button, Lightbox, Pane, Workspace } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
    import { lightboxRenderers } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const picture = (fill, width, height) => "data:image/svg+xml," + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='" + width + "' height='" + height + "'><rect width='100%' height='100%' fill='" + fill + "'/><circle cx='50%' cy='50%' r='20%' fill='#fff7'/></svg>");
    const query = new URLSearchParams(location.search);
    const words = "The roof is done, the gutter follows in spring. ".repeat(12);
    const folder = {
      offer: { name: "Offer.pdf", src: "/offer.pdf" },
      photo: { name: "Meadow.png", src: picture("#a8a29e", 1200, 800) },
      stamp: { name: "Stamp.png", src: picture("#93c5fd", 300, 200) },
      notes: { name: "Notes.md", file: { path: "Notes.md", mediaType: "text/markdown" },
        load: async () => ({ encoding: "utf8", mediaType: "text/markdown", content: Array.from({ length: 30 }, (_, n) => "## Part " + (n + 1) + "\\n\\n" + words).join("\\n\\n") }) },
      film: { name: "Film.webm", src: "/film.webm" },
      tone: { name: "Tone.wav", src: "/tone.wav" },
      prices: { name: "Prices.csv", load: async () => ({ encoding: "utf8", mediaType: "text/csv", content: "Name;Units\\nOak;4\\nPine;7" }) },
      archive: { name: "Archive.zip" },
      chart: { name: "Chart", content: () => Object.assign(document.createElement("p"), { textContent: "A chart of the application" }) },
    };
    const files = query.get("files").split(",").map((name) => ({ ...folder[name], stateOf: name }));
    const [items, setItems] = createSignal(files);
    const [index, setIndex] = createSignal(0);
    const [open, setOpen] = createSignal(false);
    window.viewerClosed = 0;
    window.shownIndex = index;
    window.showFile = setIndex;
    window.newerState = (src) => setItems(files.map((file, n) => n === index() ? { ...file, src } : file));
    const mode = query.has("embedded") ? { embedded: true } : { onClose: () => { window.viewerClosed++; setOpen(false); } };
    const viewer = () => [
      createComponent(Button, { variant: "secondary", onClick: () => setOpen(true), children: "View files" }),
      createComponent(Show, { get when() { return open(); }, get children() {
        return createComponent(Lightbox, {
          get items() { return items(); }, get index() { return index(); }, onIndexChange: setIndex,
          renderers: lightboxRenderers, initialPages: query.get("initial") ?? "closed", ...mode,
        });
      } }),
    ];
    // a touch workspace shows pictures as a gallery
    render(() => query.has("gallery")
      ? createComponent(Workspace, { touch: true, get children() { return createComponent(Pane, { get children() { return viewer(); } }); } })
      : viewer(), document.getElementById("app"));
  `,
  },
  target: "browser",
  conditions: ["browser", "development"],
  format: "esm",
  splitting: true,
  naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
});
if (!result.success) throw new AggregateError(result.logs, "Could not build the fixture of the gestures");
const assets = new Map(await Promise.all(result.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));
const bodies: Record<string, { body: Buffer; type: string }> = {
  "offer.pdf": { body: Buffer.from(pdfFixture(6, 3)), type: "application/pdf" },
  "newer.pdf": { body: Buffer.from(pdfFixture(5)), type: "application/pdf" },
  "film.webm": { body: readFileSync(resolve(ui, "test/media/landscape-320x180.webm")), type: "video/webm" },
  "tone.wav": { body: Buffer.from(toneFixture()), type: "audio/wav" },
};

setDefaultTimeout(60_000);
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Point = { x: number; y: number };
/** The events of two fingers, made by hand. A gesture belongs to what lies under its first event, as in a browser. */
type Hands = {
  touch: (type: "touchstart" | "touchmove" | "touchend" | "touchcancel", fingers: Point[]) => boolean;
  gesture: (type: "gesturestart" | "gesturechange" | "gestureend", scale: number, at: Point) => boolean;
  wheel: (turned: number, at: Point) => boolean;
  touched: () => Element | undefined;
};
declare global {
  interface Window {
    hands: Hands;
    viewerClosed: number;
    shownIndex: () => number;
    showFile: (index: number) => void;
    newerState: (src: string) => void;
  }
}
type Options = { files: string; search?: string; width?: number; phone?: boolean; hold?: Promise<void> };
const load = async ({ files, search = "", width = 1440, phone, hold }: Options): Promise<Page> => {
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: "reduce",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.addInitScript(() => {
    let touched: Element | undefined;
    let held: Point[] = [];
    const under = ({ x, y }: Point) => document.elementFromPoint(x, y) ?? document.documentElement;
    const send = (target: Element, type: string, values: Record<string, unknown>) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }])));
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    window.hands = {
      touch: (type, fingers) => {
        if (type === "touchstart") touched = under(fingers[0]!);
        const target = touched ?? document.documentElement;
        const touch = ({ x, y }: Point, identifier: number) => ({ identifier, target, clientX: x, clientY: y });
        // what lifts was the last to stand somewhere
        const lifted = held.slice(fingers.length).map(touch);
        held = fingers;
        const touches = fingers.map(touch);
        return send(target, type, { touches, changedTouches: lifted.length ? lifted : touches });
      },
      gesture: (type, scale, at) => {
        if (type === "gesturestart") touched = under(at);
        return send(touched ?? document.documentElement, type, { scale, clientX: at.x, clientY: at.y });
      },
      wheel: (deltaY, at) => {
        touched = under(at);
        const event = new WheelEvent("wheel", { deltaY, ctrlKey: true, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true });
        touched.dispatchEvent(event);
        return event.defaultPrevented;
      },
      touched: () => touched,
    };
  });
  await page.route(`${origin}**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const file = bodies[path];
    if (file) {
      await hold;
      return route.fulfill({ body: file.body, contentType: file.type });
    }
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: asset, contentType: "text/javascript" });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<style>${fullCss}</style><style>${v2Css}</style>${quickBars}<style>body{margin:0}</style></head>` +
        `<body class="k2b-ui"><main id="app" class="k2-ui" style="height:700px"></main><p id="around">The page around the viewer.</p>` +
        `<script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}?files=${files}${search}`);
  await page
    .getByRole("button", { name: "View files" })
    .click()
    .catch((error: unknown) => {
      throw new AggregateError([error, ...errors], "The fixture did not start");
    });
  await page.locator("dialog.k2-lightbox:is([open], [data-inline])").waitFor();
  return page;
};
const close = (page: Page) => page.context().close();
const DRAWN = {
  offer: ".k2-lightbox-pdf[data-drawn]",
  photo: ".k2-lightbox-sheet",
  stamp: ".k2-lightbox-sheet",
  notes: ".k2-lightbox-text h2",
} as const;
const drawn = async (page: Page, file: keyof typeof DRAWN) => {
  await page.locator(DRAWN[file]).first().waitFor();
  await page.waitForFunction(() => document.querySelector<HTMLElement>(".k2-lightbox-content")?.dataset.state === "ready");
  await settled(page);
};
/** The scale of the file. A phone names it only in "…", so there the drawn file itself says it. */
const percent = (page: Page) =>
  page.evaluate(() => {
    const words = document.querySelector(".k2-lightbox-percent")?.textContent;
    if (words) return Number.parseFloat(words);
    const sheet = document.querySelector<HTMLElement>("[data-pdf-page]");
    if (sheet) return Math.round(Number(sheet.style.getPropertyValue("--total-scale-factor")) * 75);
    const image = document.querySelector<HTMLImageElement>(".k2-lightbox-image")!;
    return Math.round((image.getBoundingClientRect().width / image.naturalWidth) * 100);
  });
/** The part of the file under a place on the screen: its page, or its only sheet, and the share of it. */
const partUnder = (page: Page, at: Point) =>
  page.evaluate(({ x, y }) => {
    const sheets = [...document.querySelectorAll(".k2-lightbox-stage .k2-lightbox-sheet")];
    const sheet = sheets.findIndex((one) => {
      const box = one.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
    const box = sheets[sheet]?.getBoundingClientRect();
    if (!box) throw new Error(`Nothing of the file is at ${x}, ${y}`);
    return { sheet, across: (x - box.left) / box.width, down: (y - box.top) / box.height };
  }, at);
/** How far that part is from a place on the screen now. */
const offFrom = (page: Page, part: Awaited<ReturnType<typeof partUnder>>, at: Point) =>
  page.evaluate(
    ([{ sheet, across, down }, { x, y }]) => {
      const box = document.querySelectorAll(".k2-lightbox-stage .k2-lightbox-sheet")[sheet]!.getBoundingClientRect();
      return Math.hypot(box.left + across * box.width - x, box.top + down * box.height - y);
    },
    [part, at] as const,
  );
const HOWS = ["touch", "wheel", "gesture"] as const;
type How = (typeof HOWS)[number];
const pair = ({ x, y }: Point, apart: number): Point[] => [
  { x: x - apart / 2, y },
  { x: x + apart / 2, y },
];
/**
 * Two fingers zoom by `by` in several steps and stay down: `end` lifts them. They move on to `to`, which only fingers on
 * a screen do; the pointer of a trackpad rests meanwhile.
 */
const zoomWith = async (page: Page, how: How, at: Point, by: number, { to = at, steps = 8 }: { to?: Point; steps?: number } = {}) => {
  await page.evaluate(
    ([how, at, to, by, steps]) => {
      const pair = ({ x, y }: Point, apart: number) => [
        { x: x - apart / 2, y },
        { x: x + apart / 2, y },
      ];
      if (how === "touch") window.hands.touch("touchstart", pair(at, 80));
      if (how === "gesture") window.hands.gesture("gesturestart", 1, at);
      for (let step = 1; step <= steps; step++) {
        const now = { x: at.x + ((to.x - at.x) * step) / steps, y: at.y + ((to.y - at.y) * step) / steps };
        const scale = by ** (step / steps);
        if (how === "touch") window.hands.touch("touchmove", pair(now, 80 * scale));
        else if (how === "gesture") window.hands.gesture("gesturechange", scale, now);
        // one notch of 18 is one step of 1.2
        else window.hands.wheel((-18 * Math.log(by)) / steps / Math.log(1.2), at);
      }
    },
    [how, at, to, by, steps] as const,
  );
};
/** The fingers of a person on a phone: real ones in Chromium, their events elsewhere. Each movement goes in ten steps. */
const handOn = async (page: Page) => {
  const cdp = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
  const send = async (type: "touchStart" | "touchMove" | "touchEnd", fingers: Point[]) => {
    if (cdp) await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: fingers });
    else
      await page.evaluate(
        ([type, fingers]) =>
          window.hands.touch(type === "touchStart" ? "touchstart" : type === "touchMove" ? "touchmove" : "touchend", fingers),
        [type, fingers] as const,
      );
  };
  const go = async (steps: (share: number) => Point[]) => {
    await send("touchStart", steps(0));
    for (let step = 1; step <= 10; step++) await send("touchMove", steps(step / 10));
    await send("touchEnd", []);
    await settled(page);
  };
  const between = (from: Point, to: Point, share: number) => ({ x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share });
  return {
    /** Two fingers around `from` zoom by `by` and move on to `to`. */
    pinch: (from: Point, to: Point, by: number) => {
      const apart = by > 1 ? 80 : 160;
      return go((share) => pair(between(from, to, share), apart * (1 + (by - 1) * share)));
    },
    move: (from: Point, to: Point) => go((share) => [between(from, to, share)]),
  };
};
const end = (page: Page, how: How, at: Point) =>
  page.evaluate(
    ([how, at]) => {
      if (how === "touch") window.hands.touch("touchend", []);
      if (how === "gesture") window.hands.gesture("gestureend", 1, at);
    },
    [how, at] as const,
  );
/** The pages in view have the picture for their size. */
const sharp = (page: Page) =>
  page.waitForFunction(() => {
    const view = document.querySelector(".k2-lightbox-pdf")!.getBoundingClientRect();
    return [...document.querySelectorAll("[data-pdf-page]")].every((sheet) => {
      const box = sheet.getBoundingClientRect();
      if (box.bottom <= view.top || box.top >= view.bottom) return true;
      const image = sheet.querySelector("img");
      return image && image.naturalWidth * 1.2 >= Math.min(box.width * devicePixelRatio, 4096);
    });
  });
const touchedStands = (page: Page) => page.evaluate(() => window.hands.touched()?.isConnected);

describe("two fingers over the file", () => {
  for (const how of HOWS)
    test(`zoom a PDF by ${how} around the point between them, and no page is replaced meanwhile`, async () => {
      const page = await load({ files: "offer" });
      try {
        await drawn(page, "offer");
        const at = { x: 610, y: 520 };
        const before = await percent(page);
        const part = await partUnder(page, at);
        const pictures = () =>
          page.locator(".k2-lightbox-pdf img").evaluateAll((all) => all.map((image) => (image as HTMLImageElement).src));
        const first = await pictures();
        for (const by of [1.5, 1.4]) {
          await zoomWith(page, how, at, by);
          expect(await offFrom(page, part, at)).toBeLessThan(1.5);
          expect(await touchedStands(page)).toBe(true);
          // the first page keeps its picture and what lies on it while the fingers are on it
          expect((await pictures())[0]).toBe(first[0]!);
        }
        await end(page, how, at);
        // each start of the fingers takes the scale of that moment
        expect(await percent(page)).toBeCloseTo(before * 1.5 * 1.4, -0.5);
        await sharp(page);
        await settled(page);
        expect(await offFrom(page, part, at)).toBeLessThan(1.5);
        expect((await pictures())[0]).not.toBe(first[0]!);
      } finally {
        await close(page);
      }
    });

  for (const how of HOWS)
    for (const [what, file, at, turns] of [
      ["the corner of a page", "offer", { x: 340, y: 90 }, 0],
      ["a turned page", "offer", { x: 420, y: 300 }, 1],
      ["the corner of a picture", "photo", { x: 180, y: 120 }, 0],
      ["a picture smaller than the view", "stamp", { x: 600, y: 350 }, 0],
      ["a turned picture smaller than the view", "stamp", { x: 650, y: 320 }, 1],
    ] as const)
      test(`by ${how} keep their point on ${what}, in and out again and after they lifted`, async () => {
        const page = await load({ files: file });
        try {
          await drawn(page, file);
          for (let n = 0; n < turns; n++) await page.keyboard.press("r");
          await settled(page);
          // a place on the file near its edge, whatever its size is here
          const box = (await page.locator(".k2-lightbox-stage .k2-lightbox-sheet").first().boundingBox())!;
          const place = {
            x: Math.max(box.x + 6, Math.min(at.x, box.x + box.width - 6)),
            y: Math.max(box.y + 6, Math.min(at.y, box.y + box.height - 6)),
          };
          const before = await percent(page);
          const part = await partUnder(page, place);
          for (const by of [1.8, 0.4, 1.2]) {
            await zoomWith(page, how, place, by);
            expect(await offFrom(page, part, place)).toBeLessThan(1.5);
            await end(page, how, place);
          }
          await settled(page);
          expect(Math.abs((await percent(page)) - before * 1.8 * 0.4 * 1.2)).toBeLessThanOrEqual(1);
          expect(await offFrom(page, part, place)).toBeLessThan(1.5);
          // a button gives the file its place in the view back
          await page.keyboard.press("0");
          await settled(page);
          expect(await page.locator(".k2-lightbox-stage [style*='padding']").count()).toBe(0);
        } finally {
          await close(page);
        }
      });

  for (const file of ["offer", "photo", "stamp"] as const)
    test(`take the file along when they move on: ${file}`, async () => {
      const page = await load({ files: file, width: 390, phone: true });
      try {
        await drawn(page, file);
        const box = (await page.locator(".k2-lightbox-stage .k2-lightbox-sheet").first().boundingBox())!;
        const at = { x: box.x + box.width * 0.4, y: box.y + Math.min(box.height, 500) * 0.5 };
        const to = { x: at.x + 70, y: at.y - 45 };
        const part = await partUnder(page, at);
        await zoomWith(page, "touch", at, 1.6, { to });
        expect(await offFrom(page, part, to)).toBeLessThan(1.5);
        await end(page, "touch", to);
        await settled(page);
        expect(await offFrom(page, part, to)).toBeLessThan(1.5);
      } finally {
        await close(page);
      }
    });

  test("keep the line of a text at its height", async () => {
    const page = await load({ files: "notes" });
    try {
      await drawn(page, "notes");
      const line = page.locator(".k2-lightbox-text h2").nth(1);
      for (const how of HOWS) {
        const box = (await line.boundingBox())!;
        const at = { x: box.x + 30, y: box.y + box.height / 2 };
        await zoomWith(page, how, at, 1.5);
        await end(page, how, at);
        await settled(page);
        const now = (await line.boundingBox())!;
        expect(now.height / box.height).toBeCloseTo(1.5, 1);
        expect(Math.abs(now.y + now.height / 2 - at.y)).toBeLessThan(2);
        await zoomWith(page, how, at, 1 / 1.5);
        await end(page, how, at);
      }
    } finally {
      await close(page);
    }
  });

  test("stop at 2.5 % and 500 % without a jump", async () => {
    const page = await load({ files: "photo" });
    try {
      await drawn(page, "photo");
      const at = { x: 600, y: 400 };
      // the last of them begins at the limit
      for (const how of HOWS)
        for (const [by, limit] of [
          [20, 500],
          [1 / 20, 3],
        ] as const)
          for (const round of [1, 2, 3]) {
            const part = await partUnder(page, at);
            await zoomWith(page, how, at, by, { steps: 20 });
            if (round > 1) expect(await percent(page)).toBe(limit);
            expect(await offFrom(page, part, at)).toBeLessThan(1.5);
            await end(page, how, at);
          }
    } finally {
      await close(page);
    }
  });

  test("count once where Safari on a phone sends touch and gesture events for the same movement", async () => {
    const page = await load({ files: "photo", width: 390, phone: true });
    try {
      await drawn(page, "photo");
      const at = { x: 190, y: 380 };
      const before = await percent(page);
      await page.evaluate(
        ([at, one, two]) => {
          const { touch, gesture } = window.hands;
          touch("touchstart", [one[0]!]);
          gesture("gesturestart", 1, at);
          touch("touchstart", one);
          for (const part of [0.25, 0.5, 0.75, 1]) {
            const now = one.map((from, n) => ({ x: from.x + (two[n]!.x - from.x) * part, y: from.y }));
            touch("touchmove", now);
            gesture("gesturechange", 1 + part, at);
          }
          gesture("gestureend", 2, at);
          touch("touchend", [two[1]!]);
          touch("touchend", []);
        },
        [at, pair(at, 80), pair(at, 160)] as const,
      );
      expect(Math.abs((await percent(page)) - before * 2)).toBeLessThanOrEqual(1);
    } finally {
      await close(page);
    }
  });

  test("change no file when the first one lifts", async () => {
    const page = await load({ files: "photo,stamp", width: 390, phone: true });
    try {
      await drawn(page, "photo");
      await zoomWith(page, "touch", { x: 190, y: 380 }, 0.7);
      await page.evaluate(() => {
        const { touch } = window.hands;
        touch("touchend", [{ x: 300, y: 380 }]);
        touch("touchmove", [{ x: 80, y: 380 }]);
        touch("touchend", []);
      });
      expect(await page.evaluate(() => window.shownIndex())).toBe(0);
      expect(await page.evaluate(() => window.viewerClosed)).toBe(0);
    } finally {
      await close(page);
    }
  });

  for (const scrolled of [false, true])
    test.skipIf(browserName !== "chromium")(
      `zoom a PDF as real fingers${scrolled ? ", also when the first one scrolled it before" : ""}`,
      async () => {
        const page = await load({ files: "offer", width: 390, phone: true });
        try {
          await drawn(page, "offer");
          const cdp = await page.context().newCDPSession(page);
          const send = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: Point[]) =>
            cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
          await page.evaluate(() =>
            document.addEventListener("touchstart", ({ target }) => Object.assign(window, { finger: target }), { once: true }),
          );
          // on the first page also after the finger scrolled as far as it moves, never between two pages
          const at = { x: 200, y: 230 };
          const [left, right] = pair(at, 80);
          if (scrolled) {
            await send("touchStart", [{ x: left!.x, y: left!.y + 120 }]);
            for (let step = 1; step <= 6; step++) await send("touchMove", [{ x: left!.x, y: left!.y + 120 - step * 20 }]);
            // the finger rests, and the browser has scrolled as far as it moved
            await waitInPageAsync(page, "the finger scrolled the PDF and it rests", async () => {
              const area = document.querySelector(".k2-lightbox-pdf")!;
              const top = area.scrollTop;
              for (let frame = 0; frame < 6; frame++) await new Promise(requestAnimationFrame);
              return top > 40 && area.scrollTop === top;
            });
            await settled(page);
          }
          const part = await partUnder(page, at);
          const before = await percent(page);
          await send("touchStart", [left!, right!]);
          for (let step = 1; step <= 10; step++) await send("touchMove", pair(at, 80 + step * 8));
          await settled(page);
          expect(await offFrom(page, part, at)).toBeLessThan(1.5);
          const stands = await page.evaluate(() => {
            const finger: unknown = Reflect.get(window, "finger");
            return finger instanceof Element && finger.isConnected;
          });
          expect(stands).toBe(true);
          await send("touchEnd", []);
          await sharp(page);
          expect(Math.abs((await percent(page)) - before * 2)).toBeLessThanOrEqual(2);
          expect(await offFrom(page, part, at)).toBeLessThan(1.5);
          expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
        } finally {
          await close(page);
        }
      },
    );

  test("zoom a PDF as a real wheel with Ctrl", async () => {
    const page = await load({ files: "offer" });
    try {
      await drawn(page, "offer");
      const at = { x: 650, y: 400 };
      const part = await partUnder(page, at);
      const before = await percent(page);
      await page.mouse.move(at.x, at.y);
      await page.keyboard.down("Control");
      for (let step = 0; step < 4; step++) await page.mouse.wheel(0, -18);
      await page.keyboard.up("Control");
      await page.waitForFunction(
        (before) => Number.parseFloat(document.querySelector(".k2-lightbox-percent")!.textContent!) > before * 1.1,
        before,
      );
      await sharp(page);
      expect(await offFrom(page, part, at)).toBeLessThan(1.5);
    } finally {
      await close(page);
    }
  });
});

// What one finger does depends on the size of the file at its scale, never on where two fingers left it.
describe("one finger after two", () => {
  const index = (page: Page) => page.evaluate(() => window.shownIndex());
  const scrolledTo = (page: Page, side: "Left" | "Top") =>
    page.evaluate((side) => document.querySelector(".k2-lightbox-picture, .k2-lightbox-pdf")![`scroll${side}`], side);
  const right = { x: 300, y: 380 };
  const left = { x: 80, y: 380 };

  for (const [where, file, search] of [
    ["a photo", "photo", ""],
    ["a PDF", "offer", ""],
    ["a photo in the gallery of a touch workspace", "photo", "&gallery"],
  ] as const)
    for (const [what, pinches] of [
      ["moved it 30 px aside", [[{ x: 190, y: 380 }, { x: 220, y: 380 }, 1]]],
      ["made it a little smaller and moved it 40 px aside", [[{ x: 190, y: 380 }, { x: 230, y: 380 }, 0.92]]],
      [
        "zoomed in at one place and out at another",
        [
          [{ x: 120, y: 340 }, { x: 120, y: 340 }, 2],
          [{ x: 230, y: 400 }, { x: 230, y: 400 }, 0.45],
        ],
      ],
    ] as const)
      test(`steps from ${where} that fits, after they ${what}`, async () => {
        const page = await load({ files: `${file},stamp,notes`, search, width: 390, phone: true });
        try {
          await drawn(page, file);
          const hand = await handOn(page);
          for (const [from, to, by] of pinches) await hand.pinch(from, to, by);
          await hand.move(right, left);
          expect(await index(page)).toBe(1);
          // the next file stands in its own place, in the middle
          await drawn(page, "stamp");
          const box = (await page.locator(".k2-lightbox-stage .k2-lightbox-sheet").first().boundingBox())!;
          expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThanOrEqual(1);
          await hand.move(left, right);
          expect(await index(page)).toBe(0);
        } finally {
          await close(page);
        }
      });

  test("closes a photo that fits with a pull, also when they moved it up out of the view", async () => {
    const page = await load({ files: "photo,stamp", width: 390, phone: true });
    try {
      await drawn(page, "photo");
      const hand = await handOn(page);
      await hand.pinch({ x: 190, y: 380 }, { x: 190, y: 110 }, 1);
      await hand.move({ x: 190, y: 300 }, { x: 190, y: 480 });
      expect(await page.evaluate(() => window.viewerClosed)).toBe(1);
    } finally {
      await close(page);
    }
  });

  for (const [where, search] of [
    ["a photo", ""],
    ["a photo in the gallery of a touch workspace", "&gallery"],
  ] as const)
    test(`moves ${where} that is larger than the view, and stays with it at its edge`, async () => {
      const page = await load({ files: "photo,stamp", search, width: 390, phone: true });
      try {
        await drawn(page, "photo");
        const hand = await handOn(page);
        await hand.pinch({ x: 190, y: 380 }, { x: 190, y: 380 }, 2);
        const before = await scrolledTo(page, "Left");
        await hand.move(right, left);
        // only real fingers scroll
        if (browserName === "chromium") expect(await scrolledTo(page, "Left")).toBeGreaterThan(before + 50);
        for (let n = 0; n < 3; n++) await hand.move(right, left);
        expect(await index(page)).toBe(0);
      } finally {
        await close(page);
      }
    });

  test("stays with a PDF while one of its pages is wider than the view, also on a page that fits", async () => {
    const page = await load({ files: "offer,stamp", width: 390, phone: true });
    try {
      await drawn(page, "offer");
      const hand = await handOn(page);
      await hand.pinch({ x: 190, y: 250 }, { x: 190, y: 250 }, 1.3);
      const box = (await page.locator(".k2-lightbox-pdf-page").first().boundingBox())!;
      expect(box.width).toBeLessThan(390);
      await hand.move({ x: 300, y: 250 }, { x: 80, y: 250 });
      expect(await index(page)).toBe(0);
    } finally {
      await close(page);
    }
  });

  test.skipIf(browserName !== "chromium")("scrolls a long PDF up and down", async () => {
    const page = await load({ files: "offer,stamp", width: 390, phone: true });
    try {
      await drawn(page, "offer");
      const hand = await handOn(page);
      await hand.pinch({ x: 190, y: 380 }, { x: 220, y: 380 }, 1);
      const before = await scrolledTo(page, "Top");
      await hand.move({ x: 190, y: 560 }, { x: 190, y: 260 });
      const down = await scrolledTo(page, "Top");
      expect(down).toBeGreaterThan(before + 150);
      await hand.move({ x: 190, y: 260 }, { x: 190, y: 400 });
      expect(await scrolledTo(page, "Top")).toBeLessThan(down - 50);
      expect(await index(page)).toBe(0);
      expect(await page.evaluate(() => window.viewerClosed)).toBe(0);
    } finally {
      await close(page);
    }
  });
});

describe("what happens while two fingers hold the file", () => {
  test("a pinch that begins before the first page is there takes it as soon as it is drawn", async () => {
    const answer = Promise.withResolvers<void>();
    const page = await load({ files: "offer", hold: answer.promise });
    try {
      const at = { x: 610, y: 420 };
      await page.evaluate((fingers) => window.hands.touch("touchstart", fingers), pair(at, 80));
      await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, 120));
      answer.resolve();
      await drawn(page, "offer");
      const before = await percent(page);
      const part = await partUnder(page, at);
      await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, 120));
      expect(await percent(page)).toBe(before);
      await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, 180));
      expect(Math.abs((await percent(page)) - before * 1.5)).toBeLessThanOrEqual(1);
      expect(await offFrom(page, part, at)).toBeLessThan(1.5);
      await end(page, "touch", at);
      await sharp(page);
    } finally {
      answer.resolve();
      await close(page);
    }
  });

  test("a newer state of the file waits for the end, another file ends the gesture", async () => {
    const page = await load({ files: "offer,photo" });
    try {
      await drawn(page, "offer");
      const at = { x: 610, y: 420 };
      const count = () => page.locator("[data-pdf-page]").count();
      const part = await partUnder(page, at);
      await zoomWith(page, "touch", at, 1.4);
      const answered = page.waitForResponse((response) => response.url().endsWith("newer.pdf"));
      await page.evaluate(() => window.newerState("/newer.pdf"));
      await answered;
      await settled(page);
      for (const apart of [120, 130, 140]) {
        await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, apart));
        await settled(page);
        expect(await count()).toBe(6);
        expect(await touchedStands(page)).toBe(true);
      }
      const scale = await percent(page);
      await end(page, "touch", at);
      await page.waitForFunction(() => document.querySelectorAll("[data-pdf-page]").length === 5);
      expect(await percent(page)).toBe(scale);
      expect(await offFrom(page, part, at)).toBeLessThan(1.5);
      // the fingers stay down while the application shows another file: it opens as ever, and they do nothing to it
      await zoomWith(page, "touch", at, 1.2);
      await page.evaluate(() => window.showFile(1));
      await page.locator(".k2-lightbox-sheet img.k2-lightbox-image").waitFor();
      await settled(page);
      const opened = await percent(page);
      await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, 300));
      expect(await percent(page)).toBe(opened);
      await end(page, "touch", at);
      const next = { x: 600, y: 400 };
      await zoomWith(page, "touch", next, 1.5);
      expect(Math.abs((await percent(page)) - opened * 1.5)).toBeLessThanOrEqual(1);
    } finally {
      await close(page);
    }
  });

  test("a pinch that the system cancels ends where it is, and the pages are drawn for it", async () => {
    const page = await load({ files: "offer" });
    try {
      await drawn(page, "offer");
      const at = { x: 610, y: 420 };
      const part = await partUnder(page, at);
      await zoomWith(page, "touch", at, 2);
      await page.evaluate(() => window.hands.touch("touchcancel", []));
      const scale = await percent(page);
      await page.evaluate((fingers) => window.hands.touch("touchmove", fingers), pair(at, 400));
      expect(await percent(page)).toBe(scale);
      await sharp(page);
      expect(await offFrom(page, part, at)).toBeLessThan(1.5);
    } finally {
      await close(page);
    }
  });
});

describe("the browser zooms its page nowhere in the viewer", () => {
  /** Whether the browser gets a zoom from two fingers over the middle of this part, by each kind of event. */
  const over = (page: Page, selector: string) =>
    page
      .locator(selector)
      .filter({ visible: true })
      .first()
      .evaluate((part) => {
        const box = part.getBoundingClientRect();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const send = (type: string, values: Record<string, unknown>) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }])));
          part.dispatchEvent(event);
          return event.defaultPrevented;
        };
        const fingers = (apart: number) =>
          [-1, 1].map((side) => ({ identifier: side, target: part, clientX: x + (side * apart) / 2, clientY: y }));
        const at = { clientX: x, clientY: y };
        const wheel = new WheelEvent("wheel", { deltaY: -20, ctrlKey: true, ...at, bubbles: true, cancelable: true });
        part.dispatchEvent(wheel);
        const kept = {
          wheel: wheel.defaultPrevented,
          touchstart: send("touchstart", { touches: fingers(60), changedTouches: fingers(60) }),
          touchmove: send("touchmove", { touches: fingers(90), changedTouches: fingers(90) }),
          gesturestart: true,
          gesturechange: true,
        };
        send("touchend", { touches: [], changedTouches: fingers(90) });
        kept.gesturestart = send("gesturestart", { scale: 1, ...at });
        kept.gesturechange = send("gesturechange", { scale: 1.6, ...at });
        send("gestureend", { scale: 1.6, ...at });
        return Object.entries(kept).flatMap(([type, prevented]) => (prevented ? [] : [type]));
      });
  /** Parts of the viewer that are not the file: the browser gets nothing from them, and the file keeps its scale. */
  const still = async (page: Page, parts: string[]) => {
    const scale = await percent(page);
    for (const part of parts) expect({ part, zoomed: await over(page, part) }).toEqual({ part, zoomed: [] });
    expect(await percent(page)).toBe(scale);
  };

  test("over the head, the strip, the panel, a menu, a tooltip and the search", async () => {
    const page = await load({ files: "offer,photo,stamp", search: "&initial=open" });
    try {
      await drawn(page, "offer");
      await page.getByRole("button", { name: "Find in document" }).click();
      await settled(page);
      await still(page, [
        ".k2-lightbox-head",
        ".k2-lightbox-name",
        ".k2-lightbox-tools",
        ".k2-lightbox-tools button",
        ".k2-lightbox-jump",
        ".k2-lightbox-actions",
        ".k2-lightbox-strip",
        ".k2-lightbox-thumb",
        ".k2-lightbox-arrow",
        ".k2-lightbox-panel",
        ".k2-lightbox-panel-body",
        ".k2-lightbox-pages button",
        ".k2-lightbox-search",
        ".k2-lightbox-search input",
      ]);
      await page.locator(".k2-lightbox-scale button").click();
      await page.locator(".k2-menu").filter({ visible: true }).first().waitFor();
      await settled(page);
      await still(page, [".k2-menu", ".k2-menu [role=menuitemradio]"]);
      await page.keyboard.press("Escape");
      await hoverInPlace(page.locator(".k2-lightbox-arrow").last());
      await page.locator(".k2-tip").filter({ visible: true }).first().waitFor();
      await still(page, [".k2-tip"]);
    } finally {
      await close(page);
    }
  });

  test("on a phone over the strips and the panel from below", async () => {
    const page = await load({ files: "offer,photo", width: 390, phone: true });
    try {
      await drawn(page, "offer");
      await still(page, [".k2-lightbox-head", ".k2-lightbox-edge", ".k2-lightbox-strip"]);
      await page.locator(".k2-lightbox-info button").click();
      await page.locator(".k2-lightbox-below").waitFor();
      await settled(page);
      await still(page, [".k2-lightbox-below", ".k2-lightbox-below .k2-lightbox-panel-body", ".k2-backdrop"]);
    } finally {
      await close(page);
    }
  });

  test("over a file without a scale, which stays as it is, and over the ground beside a file", async () => {
    const page = await load({ files: "film,tone,archive,prices,chart,offer,photo,notes" });
    try {
      for (const [index, part] of [
        ".k2-lightbox-video",
        ".k2-lightbox-audio audio",
        ".k2-lightbox-notice",
        ".k2-lightbox-grid",
        ".k2-lightbox-view p",
        ".k2-lightbox-pdf[data-drawn]",
        ".k2-lightbox-picture",
        ".k2-lightbox-text h2",
      ].entries()) {
        await page.evaluate((index) => window.showFile(index), index);
        await page.locator(part).filter({ visible: true }).first().waitFor();
        await settled(page);
        const size = () =>
          page
            .locator(part)
            .first()
            .evaluate((element) => element.getBoundingClientRect().width);
        const before = await size();
        for (const over_ of [part, ".k2-lightbox-stage", ".k2-lightbox-main"])
          expect({ part, over: over_, zoomed: await over(page, over_) }).toEqual({ part, over: over_, zoomed: [] });
        if (index < 5) expect(await size()).toBe(before);
        expect(await page.evaluate(() => window.viewerClosed)).toBe(0);
      }
    } finally {
      await close(page);
    }
  });

  test("in a page only over the embedded viewer; around it, and by the keys, the browser zooms as ever", async () => {
    const page = await load({ files: "offer,photo", search: "&embedded" });
    try {
      await drawn(page, "offer");
      await still(page, [".k2-lightbox-head", ".k2-lightbox-strip"]);
      expect(await over(page, "#around")).toEqual(["wheel", "touchstart", "touchmove", "gesturestart", "gesturechange"]);
      const at = { x: 610, y: 320 };
      const before = await percent(page);
      const part = await partUnder(page, at);
      await zoomWith(page, "wheel", at, 1.5);
      expect(Math.abs((await percent(page)) - before * 1.5)).toBeLessThanOrEqual(1);
      expect(await offFrom(page, part, at)).toBeLessThan(1.5);
      const keys = () =>
        page.evaluate(() =>
          ["+", "-", "0"].map((key) => {
            const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true });
            document.querySelector(".k2-lightbox-stage")!.dispatchEvent(event);
            return event.defaultPrevented;
          }),
        );
      expect(await keys()).toEqual([false, false, false]);
      await page.getByRole("button", { name: "Full screen" }).click();
      await settled(page);
      await still(page, [".k2-lightbox-head", ".k2-lightbox-strip"]);
      expect(await over(page, "#app")).toEqual([]);
      expect(await keys()).toEqual([false, false, false]);
    } finally {
      await close(page);
    }
  });
});
