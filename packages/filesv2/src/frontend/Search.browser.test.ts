import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { appHostCss } from "../../../ui/test/app-host-fixture";
import { launchBrowser, pageErrors } from "../../../ui/test/browser";

// The real Browser in its search states, with fictional data; marks, chips and row geometry need a layout engine.
const ui = new URL("../../../ui/", import.meta.url).pathname;

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [new URL("./Search.browser-harness.tsx", import.meta.url).pathname],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-search-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Search harness build failed");
  return build.outputs[0]!.text();
};

const desktop: BrowserContextOptions = { viewport: { width: 1280, height: 800 } };
const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

let browser: Browser;
let harness: string;
let css: string;
beforeAll(async () => {
  [harness, css] = await Promise.all([buildHarness(), appHostCss(resolve(import.meta.dir, "../styles/app.css"))]);
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

const page = (lang: string) =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<link rel="stylesheet" href="/tabler.css"><style>${css}</style></head>` +
  `<body class="k2b-ui" data-theme="light" style="margin:0;height:100vh"><div id="root" style="height:100vh;display:flex"></div>` +
  `<script src="/harness.js"></script></body></html>`;

const open = async (options: BrowserContextOptions, hash: string, lang = "en") => {
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  const tab = await context.newPage();
  const errors = pageErrors(tab);
  await tab.route("http://files-search.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/app/filesv2") return route.fulfill({ contentType: "text/html", body: page(lang) });
    if (path === "/harness.js") return route.fulfill({ contentType: "text/javascript", body: harness });
    if (path === "/tabler.css") return route.fulfill({ contentType: "text/css", body: readFileSync(`${ui}dist/tabler.css`, "utf8") });
    if (path.endsWith(".woff2")) return route.fulfill({ contentType: "font/woff2", body: readFileSync(`${ui}dist${path}`) });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await tab.goto(`http://files-search.test/app/filesv2#${hash}`);
  await tab.waitForSelector(".filesv2-browser__header");
  await tab.evaluate(() => document.fonts.ready);
  return { tab, errors };
};
/** Another state of the same page: the harness follows the hash without loading again. */
const show = (tab: Page, hash: string) => tab.evaluate((next) => (window.location.hash = next), hash);
/**
 * Reduced motion makes these rows static. Visibility forces their layout; loaded fonts make its measurements final.
 * Do not wait for a document resize or paint event: WebKit can defer its first delivery even with these rows laid out (#5003).
 */
const searchRowsReady = async (tab: Page, selector: string) => {
  await tab.locator(selector).first().waitFor();
  await tab.evaluate(() => document.fonts.ready);
};
const requested = async (tab: Page) => JSON.parse((await tab.getAttribute("#root", "data-search")) ?? "undefined");
const box = (tab: Page, selector: string) =>
  tab.$eval(selector, (element) => {
    const { top, height } = element.getBoundingClientRect();
    return { top, height };
  });

describe("Files search in a browser", () => {
  for (const [device, options, lang] of [
    ["desktop", desktop, "en"],
    ["phone", phone, "en"],
    ["phone German", phone, "de"],
  ] as const) {
    test(`${device}: results mark the match in name and folder and count all hits; loading keeps the geometry`, async () => {
      const { tab, errors } = await open(options, "results", lang);
      const loadingLabel = lang === "de" ? "Suche läuft…" : "Searching…";
      const selectLabel = lang === "de" ? "Auswählen" : "Select";
      try {
        await searchRowsReady(tab, ".filesv2-list__row");
        const row = tab.locator(".filesv2-list__row", { hasText: "Rechnung Oktober.pdf" });
        expect(await row.locator(".filesv2-list__name mark").allTextContents()).toEqual(["Rechnung"]);
        expect(await row.locator(".filesv2-list__detail").textContent()).toBe("Kunden/Bäckerei Sonnenschein");
        // A folder segment that matched is marked too; a hit directly in the folder names that folder.
        const nested = tab.locator(".filesv2-list__row", { hasText: "Rechnung-2026-031.pdf" });
        expect(await nested.locator(".filesv2-list__detail mark").allTextContents()).toEqual(["Rechnung"]);
        expect(await tab.locator(".filesv2-list__row", { hasText: "Team Nordlicht" }).locator(".filesv2-list__name").textContent()).toBe(
          "Rechnungen",
        );
        expect(await tab.locator(".filesv2-toolbar").textContent()).toContain(lang === "de" ? "7 Treffer" : "7 results");
        expect(
          await tab
            .getByRole("group", { name: lang === "de" ? "Suchfilter" : "Search filters" })
            .getByRole("button")
            .count(),
        ).toBe(3);
        // The list, grid and tree switch has no meaning for results.
        expect(await tab.getByRole("radiogroup", { name: lang === "de" ? "Ansicht" : "View" }).isVisible()).toBe(false);
        expect(await tab.locator(".filesv2-toolbar").getByText(loadingLabel, { exact: true }).isVisible()).toBe(false);
        expect(await tab.getByRole("button", { name: selectLabel, exact: true }).isVisible()).toBe(true);
        const heights = await tab.$$eval(".filesv2-list__row", (rows) => rows.map((item) => item.getBoundingClientRect().height));
        expect(new Set(heights)).toEqual(new Set([40]));
        const mark = await row.locator(".filesv2-list__name mark").evaluate((element) => {
          const style = getComputedStyle(element);
          return { background: style.backgroundColor, padding: style.paddingLeft };
        });
        expect(mark.background).not.toBe("rgba(0, 0, 0, 0)");
        expect(mark.padding).toBe("0px");
        expect(await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

        const toolbar = await box(tab, ".filesv2-toolbar");
        const firstHit = await box(tab, ".filesv2-list__row");
        await show(tab, "loading");
        await searchRowsReady(tab, ".filesv2-search-loading__row");
        // Nothing above the results moves, and the placeholder rows sit where the hits were.
        expect(await box(tab, ".filesv2-toolbar")).toEqual(toolbar);
        expect(await tab.locator(".filesv2-toolbar").getByText(loadingLabel, { exact: true }).isVisible()).toBe(true);
        expect(await tab.getByRole("button", { name: selectLabel, exact: true }).isVisible()).toBe(false);
        const rows = await tab.$$eval(".filesv2-search-loading__row", (items) => items.map((item) => item.getBoundingClientRect()));
        expect(new Set(rows.map((item) => item.height))).toEqual(new Set([40]));
        expect(rows[0]!.top).toBe(firstHit.top);
        expect(await tab.locator(".filesv2-list__row").count()).toBe(0);
        await show(tab, "results");
        await searchRowsReady(tab, ".filesv2-list__row");
        expect(await box(tab, ".filesv2-toolbar")).toEqual(toolbar);
        expect(await box(tab, ".filesv2-list__row")).toEqual(firstHit);
        expect(await tab.locator(".filesv2-toolbar").getByText(loadingLabel, { exact: true }).isVisible()).toBe(false);
        expect(await tab.getByRole("button", { name: selectLabel, exact: true }).isVisible()).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }

  test("filter chips ask for the next search and keep the query; an empty filtered search offers Reset filters", async () => {
    const { tab } = await open(desktop, "results");
    try {
      await tab.getByRole("button", { name: "Type" }).click();
      await tab.getByRole("menuitemradio", { name: "PDFs" }).click();
      expect(await requested(tab)).toMatchObject({ q: "rechnung", kind: "pdf" });
      await show(tab, "empty?kind=pdf&modified=week");
      const message = tab.getByText("Nothing below this folder matches the search and its filters.");
      await message.waitFor();
      await tab.getByRole("button", { name: "Reset filters" }).last().click();
      const next = await requested(tab);
      expect(next).toMatchObject({ q: "rechnung" });
      expect(next.kind).toBeUndefined();
      expect(next.modified).toBeUndefined();
    } finally {
      await tab.context().close();
    }
  });

  test("a spent search budget explains itself and offers exact names or the folder; other failures offer a retry", async () => {
    const { tab } = await open(phone, "limited");
    try {
      expect(await tab.getByText("This search takes too long").isVisible()).toBe(true);
      // A failure shows no count of zero results.
      expect(await tab.locator(".filesv2-toolbar").textContent()).not.toContain("result");
      await tab.getByRole("button", { name: "Search exact names" }).click();
      expect(await requested(tab)).toMatchObject({ q: "rechnung", exact: true });
      await tab.getByRole("button", { name: "Show folder" }).click();
      expect(await requested(tab)).toBeNull();
      expect(await tab.getByRole("searchbox").inputValue()).toBe("rechnung");
      await show(tab, "error");
      await tab.getByText("The search failed").waitFor();
      await tab.getByRole("button", { name: "Try again" }).click();
      expect(await tab.getAttribute("#root", "data-retried")).toBe("true");
    } finally {
      await tab.context().close();
    }
  });

  test("German: an unknown total says how many hits this page holds", async () => {
    const { tab } = await open(desktop, "unknown", "de");
    try {
      expect(await tab.locator(".filesv2-toolbar").textContent()).toContain("7 Treffer auf dieser Seite");
      expect(await tab.getByRole("button", { name: "Typ" }).isVisible()).toBe(true);
    } finally {
      await tab.context().close();
    }
  });
});

// The field on a phone while the folder answers late: what the person typed after Enter stays when the answer to their
// own search arrives, a refresh of the shown search keeps words not sent yet, and another search brings its own words.
describe("Files search field while answers arrive", () => {
  type Typed = { value: string; caret: number };
  const field = (tab: Page) => tab.locator(".filesv2-search input");
  /** The field holds what was typed, the caret where it was typed, the focus, and is the same element. */
  const expectTyped = async (tab: Page, typed: Typed, step: string) => {
    const state = await tab.evaluate(() => {
      const { input } = (window as unknown as { searchProbe: { input: HTMLInputElement } }).searchProbe;
      return {
        focused: document.activeElement === input,
        same: document.querySelector(".filesv2-search input") === input,
        value: input.value,
        start: input.selectionStart,
      };
    });
    expect({ step, ...state }).toEqual({ step, focused: true, same: true, value: typed.value, start: typed.caret });
  };
  const typeKeys = async (tab: Page, typed: Typed, text: string) => {
    for (const key of text) {
      await tab.keyboard.type(key);
      typed.value = typed.value.slice(0, typed.caret) + key + typed.value.slice(typed.caret);
      typed.caret += 1;
      await expectTyped(tab, typed, `after "${key}"`);
    }
  };
  /** Taps into the field, puts the caret at its end and remembers the element. */
  const tapField = async (tab: Page, touch: boolean): Promise<Typed> => {
    await (touch ? field(tab).tap() : field(tab).click());
    const value = await tab.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>(".filesv2-search input")!;
      input.setSelectionRange(input.value.length, input.value.length);
      Object.assign(window, { searchProbe: { input } });
      return input.value;
    });
    return { value, caret: value.length };
  };

  for (const [device, options] of [
    ["phone", phone],
    ["desktop", desktop],
  ] as const) {
    test(`${device}: words typed after Enter stay when the own search answers late, also between two letters`, async () => {
      const { tab, errors } = await open(options, "results");
      try {
        const typed = await tapField(tab, options.hasTouch === true);
        for (let left = typed.value.length; left > 0; left--) await tab.keyboard.press("Backspace");
        Object.assign(typed, { value: "", caret: 0 });
        await typeKeys(tab, typed, "angebot");
        await tab.keyboard.press("Enter");
        expect(await requested(tab)).toMatchObject({ q: "angebot" });
        // the answer is still on its way: the person goes on typing, also between two letters
        await typeKeys(tab, typed, " neu");
        await tab.evaluate(() => document.querySelector<HTMLInputElement>(".filesv2-search input")!.setSelectionRange(2, 2));
        typed.caret = 2;
        await typeKeys(tab, typed, "x");
        await show(tab, "results?q=angebot");
        await tab.waitForFunction(() => document.querySelector(".filesv2-list__row") !== null);
        await expectTyped(tab, typed, "after the answer to the own search");
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }

  test("phone: a refresh of the shown search keeps words not sent; another search brings its own words", async () => {
    const { tab, errors } = await open(phone, "results");
    try {
      const typed = await tapField(tab, true);
      await typeKeys(tab, typed, " 2026");
      // the same search again (a live refresh or a page more): a new answer for the same address
      await show(tab, "results?q=rechnung");
      await tab.waitForTimeout(100);
      await expectTyped(tab, typed, "after a refresh of the shown search");
      // another search with the same words (a filter): the address changed, so the field shows that search's words
      await show(tab, "results?q=rechnung&kind=pdf");
      await tab.waitForFunction(() => document.querySelector<HTMLInputElement>(".filesv2-search input")?.value === "rechnung");
      // and another search with other words
      await show(tab, "results?q=vorlage");
      await tab.waitForFunction(() => document.querySelector<HTMLInputElement>(".filesv2-search input")?.value === "vorlage");
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });

  test("phone: another search with the sent words is no answer to the field; the words typed since go", async () => {
    const { tab, errors } = await open(phone, "results");
    try {
      const typed = await tapField(tab, true);
      for (let left = typed.value.length; left > 0; left--) await tab.keyboard.press("Backspace");
      Object.assign(typed, { value: "", caret: 0 });
      await typeKeys(tab, typed, "angebot");
      await tab.keyboard.press("Enter");
      expect(await requested(tab)).toMatchObject({ q: "angebot" });
      await typeKeys(tab, typed, " neu");
      // a filtered search with the same words comes instead of the sent one: its own address, so its own words
      await show(tab, "results?q=angebot&kind=pdf");
      await tab.waitForFunction(() => document.querySelector<HTMLInputElement>(".filesv2-search input")?.value === "angebot");
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  });
});
