import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { files } from "@k2b/stdlib/browser";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../test/browser";
import { quickBars, readInside, stateMark, statePdf, stateShows, watchedPages, watchPages } from "../../test/lightbox-states";

// #7018: a file that is made again while the v2 Lightbox shows it. Items with the same `stateOf` are its states; the
// shown one stays, with its page, place, scale and turn, until the newer one is drawn. The test decides when each state
// answers, and looks at the pages in every frame. `LIGHTBOX_SHOTS=<dir>` keeps pictures of one change.
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/v2.css"), "utf8");
const origin = "http://k2-lightbox-states.test/";
const icons = readFileSync(resolve(ui, "dist/tabler.css"), "utf8").replace(/url\((["']?)(?:\.\/)?(?!data:|https?:)/g, `url($1${origin}`);
const entry = resolve(import.meta.dir, "lightbox-states.fixture.ts");

type State = {
  /** Three pages in portrait unless the test says otherwise. */
  pages?: number;
  /** Every n-th page is in landscape. */
  landscape?: number;
  /** Lines of text on a page; 70 fill it. */
  lines?: number;
  kind?: "pdf" | "svg" | "csv" | "xlsx" | "mp4" | "md" | "ts" | "zip" | "content";
  name?: string;
  /** The identity; `null` leaves the property out. */
  stateOf?: string | null;
  /** The loader answers only when the test says so; a deaf one also does not listen to its signal. */
  hold?: "listens" | "deaf";
};
type Harness = {
  give: (state: number, options?: State) => void;
  /** Passes the item of a state again, as an application does that drops a newer one. */
  again: (state: number) => void;
  /** What `onShown` told so far: the state, or `null` for none. */
  named: (number | null)[];
  /** Two files side by side; the second one carries the same identity by mistake. */
  neighbours: () => void;
  step: (index: number) => void;
  answer: (state: number) => void;
  refuse: (state: number) => void;
  signals: Record<number, AbortSignal>;
  asked: number[];
  opened: string[];
  printed: number[];
  live: { addresses: Set<string>; workers: number };
};
declare global {
  interface Window {
    states: Harness;
  }
}

const built = await Bun.build({
  entrypoints: [entry],
  files: {
    [entry]: `
    import { createSignal } from "solid-js";
    import { createComponent, render } from "solid-js/web";
    import { Lightbox } from ${JSON.stringify(resolve(ui, "dist/browser/v2/index.js"))};
    import { lightboxRenderers } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
    const query = new URLSearchParams(location.search);
    const held = {};
    const given = {};
    const harness = Object.assign(window.states, {
      signals: {}, asked: [], opened: [], printed: [], named: [],
      answer: (state) => held[state].answer(),
      refuse: (state) => held[state].refuse(new Error("offline")),
    });
    const item = (state, { pages = 3, landscape = 0, lines = 6, kind = "pdf", name = "Offer 1047." + kind, stateOf = "offer:1047", hold } = {}) => ({
      name,
      ...(stateOf === null ? {} : { stateOf }),
      downloadUrl: "/download?state=" + state,
      ...(kind === "content" ? { content: () => document.createTextNode("Drawing " + state) } : {}),
      // a text comes as its words, every other kind from an address
      [kind === "md" || kind === "ts" ? "load" : "src"]: (signal) => {
        harness.asked.push(state);
        harness.signals[state] = signal;
        const words = Array.from({ length: pages * 20 }, (_, n) => "// state " + state + ", line " + n);
        const address = kind === "md" ? { encoding: "utf8", mediaType: "text/markdown", content: words.join("\\n\\n") }
          : kind === "ts" ? { encoding: "utf8", mediaType: "text/plain", content: words.join("\\n") }
          : "/state." + kind + "?" + new URLSearchParams({ state, pages, landscape, lines });
        if (!hold) return Promise.resolve(address);
        return new Promise((resolve, reject) => {
          held[state] = { answer: () => resolve(address), refuse: reject };
          if (hold === "listens") signal.addEventListener("abort", () => reject(signal.reason));
        });
      },
    });
    const [items, setItems] = createSignal([]);
    const [index, setIndex] = createSignal(0);
    let mounted = false;
    const mount = () => {
      if (mounted) return;
      mounted = true;
      const embedded = query.has("embedded");
      render(() => createComponent(Lightbox, {
        get items() { return items(); },
        embedded,
        get index() { return embedded ? undefined : index(); },
        onIndexChange: setIndex,
        onClose: () => {},
        onShown: (shown) => harness.named.push(shown ? Number(Object.keys(given).find((state) => given[state] === shown)) : null),
        renderers: lightboxRenderers,
      }), document.getElementById("app"));
    };
    harness.give = (state, options) => { given[state] = item(state, options); setItems([given[state]]); mount(); };
    harness.again = (state) => setItems([given[state]]);
    harness.neighbours = () => { setItems([item(1), item(2, { name: "Offer 1048.pdf" })]); mount(); };
    harness.step = setIndex;
    window.open = (address) => { harness.opened.push(String(address)); return null; };
    window.print = () => {
      window.dispatchEvent(new Event("beforeprint"));
      harness.printed.push(document.querySelectorAll(".k2-lightbox-paper img").length);
      window.dispatchEvent(new Event("afterprint"));
    };
    document.body.dataset.ready = "";
  `,
  },
  target: "browser",
  conditions: ["browser", "development"],
  format: "esm",
  splitting: true,
  naming: { entry: "entry.js", chunk: "chunk-[hash].js" },
});
if (!built.success) throw new AggregateError(built.logs, "Could not build the fixture of the states");
const assets = new Map(await Promise.all(built.outputs.map(async (output) => [basename(output.path), await output.text()] as const)));

/** A workbook whose sheets say their state in A1, with 200 rows. */
const workbook = (state: number, sheets: readonly string[]) =>
  files.createZip(
    [
      {
        filename: "xl/workbook.xml",
        source: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
          .map((name, n) => `<sheet name="${name}" sheetId="${n + 1}" r:id="rId${n + 1}"/>`)
          .join("")}</sheets></workbook>`,
      },
      {
        filename: "xl/_rels/workbook.xml.rels",
        source: `<Relationships>${sheets
          .map(
            (_, n) =>
              `<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n + 1}.xml"/>`,
          )
          .join("")}</Relationships>`,
      },
      ...sheets.map((_, n) => ({
        filename: `xl/worksheets/sheet${n + 1}.xml`,
        source: `<worksheet><sheetData>${Array.from({ length: 200 }, (_, row) => `<row r="${row + 1}"><c r="A${row + 1}"><v>${state * 100 + row}</v></c></row>`).join("")}</sheetData></worksheet>`,
      })),
    ],
    { compressionLevel: 0 },
  );

const shots = process.env.LIGHTBOX_SHOTS;
// each test draws many documents, and the test machines are busy
setDefaultTimeout(60_000);
let browser: Browser;
/** With scroll bars that take room, as on a computer with a mouse; only while "scroll bars that take room" runs. */
let barred: Browser | undefined;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

const EMBEDDED = "dialog.k2-lightbox[data-inline]";
const WHOLE = "dialog.k2-lightbox[open]";
const CLOCK = Date.UTC(2026, 0, 5, 9);
type Options = { embedded?: boolean; bars?: boolean; width?: number; dark?: boolean; clock?: boolean; motion?: boolean };
const open = async ({ embedded = false, bars = false, width = 1440, dark = false, clock = false, motion = false }: Options = {}) => {
  const phone = width < 600;
  const context = await ((bars && barred) || browser).newContext({
    viewport: { width, height: phone ? 844 : 900 },
    reducedMotion: motion ? "no-preference" : "reduce",
    colorScheme: dark ? "dark" : "light",
    ...(phone ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  if (clock) await page.clock.install({ time: CLOCK });
  // every address and every worker the page holds, counted from its first line on
  await page.addInitScript(() => {
    const live: Harness["live"] = { addresses: new Set(), workers: 0 };
    Object.assign(window, { states: { live } });
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (source) => {
      const address = createObjectURL.call(URL, source);
      live.addresses.add(address);
      return address;
    };
    URL.revokeObjectURL = (address) => {
      live.addresses.delete(address);
      revokeObjectURL.call(URL, address);
    };
    window.Worker = class extends Worker {
      #ended = false;
      constructor(...from: ConstructorParameters<typeof Worker>) {
        super(...from);
        live.workers++;
      }
      override terminate() {
        if (!this.#ended) live.workers--;
        this.#ended = true;
        super.terminate();
      }
    };
  });
  await page.route(`${origin}**`, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice(1);
    const state = Number(url.searchParams.get("state"));
    const pages = Number(url.searchParams.get("pages"));
    if (path === "state.pdf")
      return route.fulfill({
        body: statePdf(state, pages, Number(url.searchParams.get("landscape")), Number(url.searchParams.get("lines"))),
        contentType: "application/pdf",
      });
    if (path === "state.svg")
      return route.fulfill({
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${pages * 400}" height="800"><rect width="100%" height="100%" fill="hsl(${state * 60} 40% 60%)"/></svg>`,
        contentType: "image/svg+xml",
      });
    if (path === "state.csv")
      return route.fulfill({
        body: `Name;Units\n${Array.from({ length: 300 }, (_, row) => `${stateMark(state)} box ${row};${row}`).join("\n")}`,
        contentType: "text/csv",
      });
    // the second state brings its sheets in another order, the third one lost the sheet "Pine"
    if (path === "state.xlsx")
      return route.fulfill({
        body: Buffer.from(await workbook(state, [["Oak", "Pine"], ["Elm", "Pine", "Oak"], ["Oak"]][state - 1]!)),
      });
    const asset = assets.get(path);
    if (asset) return route.fulfill({ body: asset, contentType: "text/javascript" });
    if (path.endsWith(".woff2") || path.endsWith(".woff")) return route.fulfill({ path: resolve(ui, "dist", path) });
    if (path) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body:
        `<!doctype html><html lang="en"${dark ? ' class="dark"' : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
        `<style>${css}</style>${quickBars}<style>${icons}</style><style>body{margin:0;padding:${phone ? 0 : 32}px;--k2b-surface:Canvas}</style></head>` +
        `<body><main id="app" class="k2-ui" style="height:600px"></main><script type="module" src="/entry.js"></script></body></html>`,
    });
  });
  const errors = pageErrors(page);
  await page.goto(`${origin}${embedded ? "?embedded" : ""}`);
  await page
    .waitForFunction(() => document.body.dataset.ready === "")
    .catch((error: unknown) => {
      throw new AggregateError([error, ...errors], "The fixture did not start");
    });
  return { page, errors, viewer: page.locator("dialog.k2-lightbox"), root: embedded ? EMBEDDED : WHOLE };
};
const give = (page: Page, state: number, options?: State) =>
  page.evaluate(([state, options]) => window.states.give(state, options), [state, options] as const);
const jumpTo = async (page: Page, number: number) => {
  const field = page.locator(".k2-lightbox-jump");
  await field.fill(String(number));
  await field.press("Enter");
  await page.locator(`[data-pdf-page="${number - 1}"] img`).waitFor();
};
const shot = async (page: Page, file: string) => {
  if (!shots) return;
  await settled(page);
  await page.screenshot({ path: `${shots}/${file}` });
};

/** The scale of the pages; a phone names it only in "…". */
const scaleOf = (area: Locator) =>
  area.evaluate((element) => element.querySelector<HTMLElement>("[data-pdf-page]")!.style.getPropertyValue("--total-scale-factor"));

describe("a newer state of the shown file", () => {
  for (const embedded of [true, false])
    test(`ten in a row keep page, place and scale in every frame, ${embedded ? "in the page" : "over the whole page"}`, async () => {
      const { page, root, errors } = await open({ embedded });
      try {
        await give(page, 1, { pages: 6 });
        await stateShows(page, root, 1);
        await readInside(page, root, 3);
        await watchPages(page, root);
        for (let state = 2; state <= 11; state++) {
          await give(page, state, { pages: 6 });
          await stateShows(page, root, state);
        }
        const seen = await watchedPages(page);
        expect(seen.bare).toEqual([]);
        expect(seen.mixed).toEqual([]);
        // not one frame showed another page, another place or another scale
        expect(seen.places).toEqual([expect.objectContaining({ page: 3, jump: "3", scale: "207%" })]);
        expect(seen.states).toEqual(Array.from({ length: 11 }, (_, n) => stateMark(n + 1)));
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

  test("the page, the scale and the turn a person chooses while it loads count", async () => {
    const { page, root, viewer } = await open();
    try {
      await give(page, 1, { pages: 6 });
      await stateShows(page, root, 1);
      await give(page, 2, { pages: 6, hold: "listens" });
      await readInside(page, root, 4);
      await viewer.getByRole("button", { name: "Rotate clockwise" }).click();
      await jumpTo(page, 5);
      await settled(page);
      await watchPages(page, root);
      await page.evaluate(() => window.states.answer(2));
      await stateShows(page, root, 2);
      const seen = await watchedPages(page);
      expect(seen.bare).toEqual([]);
      expect(seen.places).toEqual([expect.objectContaining({ jump: "5", scale: "207%" })]);
      const turn = await page.locator('[data-pdf-page="4"] .k2-lightbox-pdf-turn').getAttribute("style");
      expect(turn).toContain("rotate(90deg)");
    } finally {
      await page.context().close();
    }
  });

  test("a shorter document shows its last page, a longer one and another format keep the page and the scale", async () => {
    const { page, root } = await open();
    try {
      await give(page, 1, { pages: 6 });
      await stateShows(page, root, 1);
      await readInside(page, root, 5);
      const place = async (state: number, options: State) => {
        await watchPages(page, root);
        await give(page, state, options);
        await stateShows(page, root, state);
        await settled(page);
        const seen = await watchedPages(page);
        expect({ bare: seen.bare, mixed: seen.mixed }).toEqual({ bare: [], mixed: [] });
        // the old place, then the new one: nothing between them
        expect(seen.places.length).toBeLessThanOrEqual(2);
        return seen.places.at(-1)!;
      };
      const last = await place(2, { pages: 2 });
      expect(last).toMatchObject({ jump: "2", scale: "207%" });
      // the last page from its top, with the room above it that every page gets
      const [sheet, area] = await Promise.all([
        page.locator('[data-pdf-page="1"]').boundingBox(),
        page.locator(".k2-lightbox-pdf").boundingBox(),
      ]);
      expect(sheet!.y - area!.y).toBeGreaterThanOrEqual(0);
      expect(sheet!.y - area!.y).toBeLessThanOrEqual(68);
      expect(await place(3, { pages: 9 })).toEqual(last);
      expect(await place(4, { pages: 9, landscape: 1 })).toMatchObject({ jump: "2", scale: "207%" });
    } finally {
      await page.context().close();
    }
  });

  test("a scale nobody chose fits the newer document as at its opening", async () => {
    const { page, root } = await open({ width: 390 });
    const percent = () => scaleOf(page.locator(".k2-lightbox-pdf"));
    try {
      await give(page, 1);
      await stateShows(page, root, 1);
      const portrait = await percent();
      await give(page, 2, { landscape: 1 });
      await stateShows(page, root, 2);
      const landscape = await percent();
      expect(landscape).not.toBe(portrait);
      const fits = await page.locator(".k2-lightbox-pdf").evaluate((area) => area.scrollWidth <= area.clientWidth);
      expect(fits).toBe(true);
      await give(page, 3);
      await stateShows(page, root, 3);
      expect(await percent()).toBe(portrait);
    } finally {
      await page.context().close();
    }
  });

  test("an open search stays, searches the new text and keeps the focus", async () => {
    const { page, root, viewer } = await open();
    try {
      await give(page, 1, { pages: 4 });
      await stateShows(page, root, 1);
      await viewer.getByRole("button", { name: "Find in document" }).click();
      const field = viewer.getByRole("searchbox", { name: "Find in document" });
      const count = viewer.locator(".k2-lightbox-search [role=status]");
      await field.fill("of page");
      await count.getByText("1 / 24").waitFor();
      await field.press("Enter");
      await count.getByText("2 / 24").waitFor();
      await watchPages(page, root);
      await give(page, 2, { pages: 5 });
      await stateShows(page, root, 2);
      // the count changes with the pages, not after them
      expect(await count.textContent()).toBe("2 / 30");
      expect(await field.inputValue()).toBe("of page");
      expect(await field.evaluate((input) => document.activeElement === input)).toBe(true);
      const seen = await watchedPages(page);
      expect(seen.bare).toEqual([]);
      expect(seen.places.length).toBe(1);
      // a word that only the next state has
      await field.fill("V03");
      await count.getByText("No matches").waitFor();
      await give(page, 3, { pages: 4 });
      await count.getByText("1 / 4").waitFor();
    } finally {
      await page.context().close();
    }
  });

  test("the thin line shows after 400 ms, moves nothing and goes with the change", async () => {
    const { page, root } = await open({ clock: true });
    const line = page.locator(".k2-lightbox-newer");
    try {
      await give(page, 1);
      await stateShows(page, root, 1);
      await page.clock.pauseAt(CLOCK + 3_600_000);
      const sheet = () => page.locator('[data-pdf-page="0"]').boundingBox();
      const before = await sheet();
      await give(page, 2, { hold: "listens" });
      await page.clock.runFor(399);
      expect(await line.count()).toBe(0);
      await page.clock.runFor(1);
      expect(await line.count()).toBe(1);
      expect(await sheet()).toEqual(before!);
      const [bar, main] = await Promise.all([line.boundingBox(), page.locator(".k2-lightbox-main").boundingBox()]);
      expect(bar).toEqual({ x: main!.x, y: main!.y, width: main!.width, height: 2 });
      await page.clock.resume();
      await page.evaluate(() => window.states.answer(2));
      await stateShows(page, root, 2);
      expect(await line.count()).toBe(0);
      expect(await sheet()).toEqual(before!);
    } finally {
      await page.context().close();
    }
  });

  test("of ten quick states only the last one shows, whatever order they answer in", async () => {
    const { page, root } = await open();
    try {
      await give(page, 1, { pages: 4 });
      await stateShows(page, root, 1);
      await readInside(page, root, 2);
      await watchPages(page, root);
      // a frame between two states; the odd ones do not listen to their signal and answer all the same
      await page.evaluate(async () => {
        for (let state = 2; state <= 11; state++) {
          window.states.give(state, { pages: 4, hold: state % 2 ? "deaf" : "listens" });
          await new Promise((next) => requestAnimationFrame(next));
        }
      });
      const stopped = await page.evaluate(() =>
        Object.entries(window.states.signals).map(([state, { aborted }]) => [Number(state), aborted]),
      );
      expect(stopped).toEqual([[1, false], ...Array.from({ length: 9 }, (_, n) => [n + 2, true]), [11, false]]);
      // the newest first, then an older one that fails and older ones that answer; the fifth never does
      await page.evaluate(() => window.states.answer(11));
      await page.evaluate(() => {
        window.states.refuse(9);
        window.states.answer(7);
        window.states.answer(3);
      });
      await stateShows(page, root, 11);
      await settled(page);
      const seen = await watchedPages(page);
      expect(seen.bare).toEqual([]);
      expect(seen.places.length).toBe(1);
      expect(seen.states).toEqual([stateMark(1), stateMark(11)]);
    } finally {
      await page.context().close();
    }
  });

  test("a hundred changes leave one document and no address behind", async () => {
    const { page, root } = await open({ embedded: true });
    const live = () => page.evaluate(() => ({ workers: window.states.live.workers, addresses: window.states.live.addresses.size }));
    /** The shown document, its address for the browser's own viewer, and its page on the screen and for the printer. */
    const one = { workers: 1, addresses: 1 + 1 + 1 };
    const holdsOne = () =>
      page.waitForFunction((one) => {
        const { workers, addresses } = window.states.live;
        return workers === one.workers && addresses.size === one.addresses;
      }, one);
    try {
      await give(page, 1, { pages: 1 });
      await stateShows(page, root, 1);
      await holdsOne();
      for (let state = 2; state <= 101; state++) {
        await give(page, state, { pages: 1 });
        // two of three show; the others give way on their way
        if (state % 3) await stateShows(page, root, state);
      }
      await stateShows(page, root, 101);
      await holdsOne().catch(() => {});
      expect(await live()).toEqual(one);
    } finally {
      await page.context().close();
    }
  }, 120_000);

  test("a failure replaces the pages, the next state shows at the old place, and Try again loads the newest", async () => {
    const { page, root, viewer } = await open();
    const failure = viewer.getByRole("alert").getByText("This file cannot be opened");
    try {
      await give(page, 1, { pages: 4 });
      await stateShows(page, root, 1);
      await readInside(page, root, 3);
      await watchPages(page, root);
      const [before] = (await watchedPages(page)).places;
      await page.locator(".k2-lightbox-pdf").focus();
      await give(page, 2, { pages: 4, hold: "listens" });
      await page.evaluate(() => window.states.refuse(2));
      await failure.waitFor();
      expect(await page.locator("[data-pdf-page]").count()).toBe(0);
      // the keys stay with the viewer
      expect(await viewer.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
      await give(page, 3, { pages: 4 });
      await stateShows(page, root, 3);
      expect(await failure.count()).toBe(0);
      const same = async () => {
        await settled(page);
        await watchPages(page, root);
        const seen = await watchedPages(page);
        expect(seen.places).toEqual([before!]);
      };
      await same();
      await give(page, 4, { pages: 4, hold: "listens" });
      await page.evaluate(() => window.states.refuse(4));
      await failure.waitFor();
      const asked = await page.evaluate(() => window.states.asked.splice(0).at(-1));
      expect(asked).toBe(4);
      await viewer.getByRole("button", { name: "Try again" }).click();
      await page.waitForFunction(() => window.states.asked.length === 1);
      expect(await page.evaluate(() => window.states.asked)).toEqual([4]);
      await page.evaluate(() => window.states.answer(4));
      await stateShows(page, root, 4);
      await same();
    } finally {
      await page.context().close();
    }
  });

  test("an older failure never shows while a newer state is on its way", async () => {
    const { page, root } = await open();
    try {
      await give(page, 1);
      await stateShows(page, root, 1);
      await watchPages(page, root);
      await give(page, 2, { hold: "deaf" });
      await give(page, 3, { hold: "deaf" });
      await page.evaluate(() => window.states.refuse(2));
      await settled(page);
      await page.evaluate(() => window.states.answer(3));
      await stateShows(page, root, 3);
      expect((await watchedPages(page)).bare).toEqual([]);
    } finally {
      await page.context().close();
    }
  });

  test("download, a new tab and print take the shown state, and a print that began ends with its document", async () => {
    const { page, root, viewer } = await open();
    const download = viewer.getByRole("link", { name: "Download", exact: true });
    const command = async (name: string) => {
      await viewer.locator(".k2-lightbox-actions").getByRole("button", { name: "More" }).click();
      await page.getByRole("menuitem", { name }).click();
    };
    const tab = async () => {
      await command("Open in new tab");
      return page.evaluate(async () => {
        const text = await (await fetch(window.states.opened.at(-1)!)).text();
        return /V\d\d/.exec(text)?.[0];
      });
    };
    const print = async (nth: number) => {
      await command("Print");
      return async () => {
        await page.waitForFunction((nth) => window.states.printed.length === nth, nth);
        return page.evaluate(() => window.states.printed.at(-1));
      };
    };
    try {
      await give(page, 1, { pages: 12 });
      await stateShows(page, root, 1);
      await give(page, 2, { pages: 2, hold: "listens" });
      expect(await download.getAttribute("href")).toBe("/download?state=1");
      expect(await tab()).toBe("V01");
      const first = await print(1);
      await page.evaluate(() => window.states.answer(2));
      await stateShows(page, root, 2);
      expect(await first()).toBe(12);
      expect(await download.getAttribute("href")).toBe("/download?state=2");
      expect(await tab()).toBe("V02");
      expect(await (await print(2))()).toBe(2);
      // the tab of the first state may still read its document
      expect(await page.evaluate(async () => (await fetch(window.states.opened[0]!)).ok)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  test("the page column keeps its place and the focus on a small page", async () => {
    const { page, root, viewer } = await open();
    const small = (number: number) => viewer.locator(`.k2-lightbox-pages [data-page="${number - 1}"]`);
    try {
      await give(page, 1, { pages: 9 });
      await stateShows(page, root, 1);
      await small(7).scrollIntoViewIfNeeded();
      await small(7).click();
      await page.waitForFunction(() => {
        const column = document.querySelector(".k2-lightbox-pages")!;
        const view = column.getBoundingClientRect();
        return [...column.querySelectorAll("button")].every((button) => {
          const box = button.getBoundingClientRect();
          return box.bottom <= view.top || box.top >= view.bottom || button.querySelector("img")?.naturalWidth;
        });
      });
      const scrolled = await viewer.locator(".k2-lightbox-pages").evaluate((column) => column.scrollTop);
      expect(scrolled).toBeGreaterThan(0);
      await page.evaluate(() => {
        Object.assign(window, { bareColumn: 0 });
        const look = () => {
          const column = document.querySelector(".k2-lightbox-pages")!;
          const view = column.getBoundingClientRect();
          for (const button of column.querySelectorAll("button")) {
            const box = button.getBoundingClientRect();
            if (box.bottom > view.top && box.top < view.bottom && !button.querySelector("img")?.naturalWidth)
              (window as unknown as { bareColumn: number }).bareColumn++;
          }
          requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await give(page, 2, { pages: 9 });
      await stateShows(page, root, 2);
      await settled(page);
      expect(await page.evaluate(() => (window as unknown as { bareColumn: number }).bareColumn)).toBe(0);
      expect(await viewer.locator(".k2-lightbox-pages").evaluate((column) => column.scrollTop)).toBe(scrolled);
      expect(await small(7).evaluate((button) => document.activeElement === button)).toBe(true);
      // the page under the focus is gone: the keys go to the document
      await give(page, 3, { pages: 3 });
      await stateShows(page, root, 3);
      expect(await page.evaluate(() => document.activeElement?.className)).toBe("k2-lightbox-pdf");
    } finally {
      await page.context().close();
    }
  });

  test("a picture stays with its scale and its place until the newer one is there", async () => {
    const { page, viewer } = await open();
    const picture = viewer.locator(".k2-lightbox-image");
    const shown = (state: number) =>
      page.waitForFunction((state) => document.querySelector(`.k2-lightbox-image[src*="state=${state}&"]`), state);
    try {
      await give(page, 1, { kind: "svg" });
      await shown(1);
      for (let press = 0; press < 3; press++) await viewer.getByRole("button", { name: "Zoom in" }).click();
      const area = viewer.locator(".k2-lightbox-picture");
      const place = () => area.evaluate((area) => [area.scrollLeft, area.scrollTop]);
      await area.evaluate((area) => area.scrollTo(150, 90));
      expect(await place()).toEqual([150, 90]);
      const percent = await page.locator(".k2-lightbox-percent").textContent();
      await give(page, 2, { kind: "svg", hold: "listens" });
      await settled(page);
      expect(await picture.getAttribute("src")).toContain("state=1&");
      await page.evaluate(() => window.states.answer(2));
      await shown(2);
      expect(await picture.count()).toBe(1);
      expect(await page.locator(".k2-lightbox-percent").textContent()).toBe(percent);
      await settled(page);
      expect(await place()).toEqual([150, 90]);
    } finally {
      await page.context().close();
    }
  });

  for (const [kind, embedded] of [
    ["md", false],
    ["md", true],
    ["ts", false],
  ] as const)
    test(`a ${kind === "md" ? "Markdown" : "code"} text keeps its place in every frame, ${embedded ? "in the page" : "over the whole page"}`, async () => {
      const { page, viewer, errors } = await open({ embedded });
      const stage = viewer.locator(".k2-lightbox-stage");
      const top = () => stage.evaluate((area) => Math.round(area.scrollTop));
      const shown = (state: number) => viewer.getByText(`// state ${state}, line 30`, { exact: true }).waitFor();
      try {
        await give(page, 1, { kind, pages: 8 });
        await shown(1);
        await settled(page);
        await stage.evaluate((area) => area.scrollTo(0, 500));
        await settled(page);
        await stage.evaluate((area) => {
          const seen: string[] = [];
          const look = () => {
            const state = /state \d+/.exec(area.textContent ?? "")?.[0] ?? "no text";
            const now = `${state} at ${Math.round(area.scrollTop)}`;
            if (seen.at(-1) !== now) seen.push(now);
            requestAnimationFrame(look);
          };
          look();
          Object.assign(window, { seen });
        });
        for (const state of [2, 3]) {
          await give(page, state, { kind, pages: 8 });
          await shown(state);
          await settled(page);
        }
        expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(
          [1, 2, 3].map((state) => `state ${state} at 500`),
        );
        // a failure takes the text away; the next state shows where the person was
        await give(page, 4, { kind, pages: 8, hold: "listens" });
        await page.evaluate(() => window.states.refuse(4));
        await viewer.getByRole("alert").waitFor();
        await give(page, 5, { kind, pages: 8 });
        await shown(5);
        await settled(page);
        expect(await top()).toBe(500);
        // a shorter text shows its end, and another file starts at its first line
        await give(page, 6, { kind, pages: 1 });
        await viewer.getByText("// state 6, line 0", { exact: true }).waitFor();
        await settled(page);
        expect(await top()).toBe(await stage.evaluate((area) => Math.min(500, area.scrollHeight - area.clientHeight)));
        await give(page, 7, { kind, pages: 8, stateOf: "another" });
        await shown(7);
        await settled(page);
        expect(await top()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

  test("a table stays until the newer one is read, and a workbook keeps its sheet while it has it", async () => {
    const { page, viewer } = await open();
    const rows = viewer.locator(".k2-lightbox-grid");
    try {
      await give(page, 1, { kind: "csv" });
      await rows.getByText("V01 box 3", { exact: true }).waitFor();
      await rows.evaluate((grid) => grid.scrollTo(0, 1200));
      await settled(page);
      await give(page, 2, { kind: "csv", hold: "listens" });
      await settled(page);
      expect(await rows.textContent()).toContain("V01 box");
      await page.evaluate(() => window.states.answer(2));
      await page.waitForFunction(() => document.querySelector(".k2-lightbox-grid")?.textContent?.includes("V02 box"));
      expect(await rows.evaluate((grid) => grid.scrollTop)).toBe(1200);

      await give(page, 1, { kind: "xlsx", stateOf: "workbook" });
      await viewer.locator(".k2-lightbox-sheet-name button").click();
      await page.getByRole("menuitemradio", { name: "Pine" }).click();
      await viewer.getByRole("table", { name: "Pine" }).getByRole("button", { name: "A1 100" }).waitFor();
      await give(page, 2, { kind: "xlsx", stateOf: "workbook" });
      await viewer.getByRole("table", { name: "Pine" }).getByRole("button", { name: "A1 200" }).waitFor();
      await give(page, 3, { kind: "xlsx", stateOf: "workbook" });
      await viewer.getByRole("table", { name: "Oak" }).getByRole("button", { name: "A1 300" }).waitFor();
    } finally {
      await page.context().close();
    }
  });

  for (const embedded of [true, false])
    test(`dropping a newer state asks nobody again and leaves the shown one of every kind, ${embedded ? "in the page" : "over the whole page"}`, async () => {
      const { page, viewer, errors } = await open({ embedded });
      try {
        let state = 0;
        for (const kind of ["md", "ts", "pdf", "svg", "csv", "xlsx"] as const) {
          state++;
          // every kind is a file of its own; a workbook has only the first three states
          const shown = kind === "xlsx" ? 1 : state;
          const options = { kind, stateOf: kind, pages: 8 };
          await page.evaluate(() => Object.assign(window.states, { named: [] }));
          await give(page, shown, options);
          await page.waitForFunction((shown) => window.states.named.at(-1) === shown, shown);
          const asked = await page.evaluate(() => window.states.asked.length);
          const named = await page.evaluate(() => window.states.named);
          const stage = page.locator(".k2-lightbox-stage");
          const text = kind === "md" || kind === "ts";
          if (text) await stage.evaluate((area) => area.scrollTo(0, 300));
          for (let drop = 0; drop < 2; drop++) {
            await give(page, 90 + drop, { ...options, hold: "listens" });
            await page.locator(".k2-lightbox-newer").waitFor();
            await page.evaluate((shown) => window.states.again(shown), shown);
            await page.locator(".k2-lightbox-newer").waitFor({ state: "detached" });
            await settled(page);
          }
          // only the two that were dropped were asked for, and the viewer said nothing new
          expect({ kind, asked: await page.evaluate((from) => window.states.asked.slice(from), asked) }).toEqual({ kind, asked: [90, 91] });
          expect({ kind, named: await page.evaluate(() => window.states.named) }).toEqual({ kind, named });
          expect(await viewer.locator(".k2-lightbox-content").getAttribute("data-state")).toBe("ready");
          if (text) {
            await viewer.getByText(`// state ${shown}, line 0`, { exact: true }).waitFor();
            expect(await stage.evaluate((area) => area.scrollTop)).toBe(300);
          }
        }
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

  test("onShown names the item of every kind once, and none while a state of another kind loads or after a failure", async () => {
    const { page, viewer } = await open();
    const named = () => page.evaluate(() => window.states.named);
    const names = (state: number | null) => page.waitForFunction((state) => window.states.named.at(-1) === state, state);
    try {
      let state = 0;
      const expected: (number | null)[] = [];
      for (const kind of ["pdf", "md", "svg", "csv"] as const) {
        await give(page, ++state, { kind });
        await names(state);
        // the one before is gone while this one loads, unless nothing stood there
        expected.push(...(state > 1 ? [null] : []), state);
        await give(page, ++state, { kind: "content" });
        await viewer.getByText(`Drawing ${state}`, { exact: true }).waitFor();
        expected.push(state);
        await give(page, ++state, { kind: "zip" });
        await viewer.getByText("There is no preview for this file.").waitFor();
        expected.push(state);
        await settled(page);
        expect(await named()).toEqual(expected);
      }
      await give(page, ++state, { kind: "pdf", hold: "listens" });
      await names(null);
      await page.evaluate((state) => window.states.refuse(state), state);
      await viewer.getByRole("button", { name: "Try again" }).waitFor();
      expect((await named()).slice(expected.length).every((name) => name === null)).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  test("Try again keeps the keys in the viewer", async () => {
    const { page, viewer } = await open({ embedded: true });
    try {
      await give(page, 1, { hold: "listens" });
      await page.waitForFunction(() => window.states.asked.includes(1));
      await page.evaluate(() => window.states.refuse(1));
      const retry = viewer.getByRole("button", { name: "Try again" });
      await retry.focus();
      await page.keyboard.press("Enter");
      await retry.waitFor({ state: "detached" });
      expect(await viewer.evaluate((dialog) => dialog.contains(document.activeElement))).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  for (const [width, dark] of [
    [1440, false],
    [390, false],
    [1440, true],
  ] as const)
    test(`one change with its line and an error look right at ${width} px${dark ? " in dark mode" : ""}`, async () => {
      const { page, root, viewer } = await open({ width, dark, motion: true });
      const kept = (step: string) => shot(page, `states-${dark ? "dark" : "light"}-${width}-${step}.png`);
      try {
        await give(page, 1, { pages: 5, lines: 70 });
        await stateShows(page, root, 1);
        await readInside(page, root, 2);
        await kept("1-before");
        await give(page, 2, { pages: 5, lines: 70, hold: "listens" });
        await page.locator(".k2-lightbox-newer").waitFor();
        await kept("2-line");
        await page.evaluate(() => window.states.answer(2));
        await stateShows(page, root, 2);
        await kept("3-after");
        await give(page, 3, { pages: 5, hold: "listens" });
        await page.evaluate(() => window.states.refuse(3));
        await viewer.getByRole("button", { name: "Try again" }).waitFor();
        await kept("4-error");
      } finally {
        await page.context().close();
      }
    });
});

describe("scroll bars that take room", () => {
  beforeAll(async () => {
    barred = await launchBrowser({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  }, 30_000);
  afterAll(async () => {
    await barred?.close();
  });

  for (const [what, options, first, second] of [
    ["a longer document in the page", { embedded: true, width: 684 }, { pages: 1, landscape: 1 }, { pages: 5 }],
    ["a longer document over the whole page", { width: 620 }, { pages: 1, landscape: 1 }, { pages: 3 }],
    ["a shorter document over the whole page", { width: 620 }, { pages: 3 }, { pages: 1, landscape: 1 }],
  ] as const)
    test(`${what} stands as at its opening, with the scroll bars it needs itself`, async () => {
      const stands = (page: Page) =>
        page.locator(".k2-lightbox-pdf").evaluate((area) => ({
          scale: area.querySelector<HTMLElement>("[data-pdf-page]")!.style.getPropertyValue("--total-scale-factor"),
          across: [area.clientWidth, area.scrollWidth],
          bar: (area as HTMLElement).offsetWidth - area.clientWidth,
        }));
      const fresh = await open({ ...options, bars: true });
      const { page, root } = await open({ ...options, bars: true });
      try {
        await give(fresh.page, 1, second);
        await stateShows(fresh.page, fresh.root, 1);
        await settled(fresh.page);
        const opening = await stands(fresh.page);
        expect(opening.across[1]).toBe(opening.across[0]!);
        // the test means something only while the bar takes room
        expect(opening.bar > 0).toBe(second.pages > 1);
        await give(page, 1, first);
        await stateShows(page, root, 1);
        for (const state of [2, 3]) {
          await give(page, state, second);
          await stateShows(page, root, state);
          await settled(page);
          expect(await stands(page)).toEqual(opening);
        }
      } finally {
        await fresh.page.context().close();
        await page.context().close();
      }
    });

  test("a picture higher than the view fits its width beside the scroll bar", async () => {
    const { page, viewer } = await open({ bars: true });
    const area = viewer.locator(".k2-lightbox-picture");
    try {
      await give(page, 1, { kind: "svg", pages: 1 });
      await area.locator("img").waitFor();
      await settled(page);
      await viewer.locator(".k2-lightbox-scale button").click();
      await page.getByRole("menuitem", { name: "Fit width" }).click();
      await settled(page);
      const [client, scroll, offset] = await area.evaluate((area: HTMLElement) => [area.clientWidth, area.scrollWidth, area.offsetWidth]);
      expect(client).toBeLessThan(offset!);
      expect(scroll).toBe(client!);
    } finally {
      await page.context().close();
    }
  });
});

describe("another file", () => {
  /** Whether the viewer began anew: the pages of the file before are gone at once. */
  const mounted = (page: Page) =>
    page.locator(".k2-lightbox-pdf").evaluate((area) => {
      Object.assign(window, { before: area });
    });
  const anew = (page: Page) => page.evaluate(() => !(window as unknown as { before: Element }).before.isConnected);

  for (const [what, first, second] of [
    ["with the same name and no identity", { stateOf: null }, { stateOf: null }],
    ["with an empty identity", { stateOf: "" }, { stateOf: "" }],
    ["with another identity", { stateOf: "offer:1" }, { stateOf: "offer:2" }],
    ["whose identity comes later", { stateOf: null }, { stateOf: "offer:1" }],
  ] as const satisfies readonly (readonly [string, State, State])[])
    test(`${what} is mounted anew on its first page`, async () => {
      const { page, root } = await open();
      try {
        await give(page, 1, { pages: 5, ...first });
        await stateShows(page, root, 1);
        await readInside(page, root, 3);
        await mounted(page);
        await give(page, 2, { pages: 5, hold: "listens", ...second });
        expect(await anew(page)).toBe(true);
        expect(await page.locator("[data-pdf-page]").count()).toBe(0);
        await page.evaluate(() => window.states.answer(2));
        await stateShows(page, root, 2);
        expect(await page.locator(".k2-lightbox-jump").inputValue()).toBe("1");
        expect(await page.locator(".k2-lightbox-percent").textContent()).toMatch(/^100\s%$/);
      } finally {
        await page.context().close();
      }
    });

  test("the neighbour in a list is another file, also with the same identity by mistake", async () => {
    const { page, root } = await open();
    try {
      await page.evaluate(() => window.states.neighbours());
      await stateShows(page, root, 1);
      await readInside(page, root, 2);
      await mounted(page);
      await page.keyboard.press("ArrowRight");
      await stateShows(page, root, 2);
      expect(await anew(page)).toBe(true);
      expect(await page.locator(".k2-lightbox-jump").inputValue()).toBe("1");
    } finally {
      await page.context().close();
    }
  });

  test("a state of another kind is mounted like a new file", async () => {
    const { page, root, viewer } = await open();
    try {
      await give(page, 1);
      await stateShows(page, root, 1);
      await mounted(page);
      await give(page, 2, { kind: "svg" });
      await viewer.locator(".k2-lightbox-image").waitFor();
      expect(await anew(page)).toBe(true);
    } finally {
      await page.context().close();
    }
  });
});
