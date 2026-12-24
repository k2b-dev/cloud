import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { appHostCss } from "../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { statePlaces } from "../../test/state-place";

// The real Browser in its search states, with fictional data; marks, chips and row geometry need a layout engine.
const ui = new URL("../../../../../../packages/ui/", import.meta.url).pathname;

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
  `<link rel="stylesheet" href="/tabler.css"><style>${css}</style><link rel="stylesheet" href="/v2.css"></head>` +
  `<body class="k2b-ui" data-theme="light" style="margin:0;height:100vh"><div id="root" class="k2-ui" style="height:100vh"></div>` +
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
    if (path === "/v2.css") return route.fulfill({ contentType: "text/css", body: readFileSync(`${ui}dist/v2.css`, "utf8") });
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
/** The details of the first hit, from the "…" at the end of its row. */
const showDetails = async (tab: Page) => {
  const row = tab.locator(".filesv2-list__row").first();
  await row.hover();
  await row.locator(".filesv2-row-menu").click();
  await tab.getByRole("menuitem", { name: "Details", exact: true }).click();
};
/** An entry of the head's "…" menu. */
const fromHeadMenu = async (tab: Page, name: string) => {
  await tab
    .locator(".filesv2-browser__header")
    .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
    .click();
  await tab.getByRole("menuitem", { name, exact: true }).click();
};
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
      // One line with a pointer, two on the phone.
      const rowHeight = device === "desktop" ? 44 : 52;
      const select = tab.getByRole("button", { name: lang === "de" ? "Auswählen" : "Select", exact: true }).filter({ visible: true });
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
        // Results are always a list, so nothing offers tiles.
        expect(await tab.getByRole("button", { name: lang === "de" ? "Als Kacheln zeigen" : "Show as tiles" }).count()).toBe(0);
        expect(await tab.locator(".filesv2-toolbar").getByText(loadingLabel, { exact: true }).isVisible()).toBe(false);
        expect(await select.isEnabled()).toBe(true);
        const heights = await tab.$$eval(".filesv2-list__row", (rows) => rows.map((item) => item.getBoundingClientRect().height));
        expect(new Set(heights)).toEqual(new Set([rowHeight]));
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
        // Nothing to choose yet: the column heads and their button wait with the list, the phone's strip keeps its place.
        if (device === "desktop") expect(await select.count()).toBe(0);
        else expect(await select.isDisabled()).toBe(true);
        const rows = await tab.$$eval(".filesv2-search-loading__row", (items) => items.map((item) => item.getBoundingClientRect()));
        expect(new Set(rows.map((item) => item.height))).toEqual(new Set([rowHeight]));
        expect(rows[0]!.top).toBe(firstHit.top);
        expect(await tab.locator(".filesv2-list__row").count()).toBe(0);
        await show(tab, "results");
        await searchRowsReady(tab, ".filesv2-list__row");
        expect(await box(tab, ".filesv2-toolbar")).toEqual(toolbar);
        expect(await box(tab, ".filesv2-list__row")).toEqual(firstHit);
        expect(await tab.locator(".filesv2-toolbar").getByText(loadingLabel, { exact: true }).isVisible()).toBe(false);
        expect(await select.isEnabled()).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });
  }

  for (const [device, options] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const)
    test(`${device}: a search without hits, a long one and a failed one stand in the middle with one sentence`, async () => {
      const { tab, errors } = await open(options, "empty", "de");
      const noHits = "Keine Treffer für „rechnung“";
      try {
        for (const [state, motif, ...words] of [
          ["empty", "search", noHits, "Probiere ein anderes Wort oder suche ab einem übergeordneten Ordner."],
          ["empty?kind=pdf", "filter", noHits, "Du kannst die Filter zurücksetzen und deine Suche behalten."],
          ["limited", "search", "Diese Suche dauert zu lange", "Du kannst genaue Namen suchen oder in einem kleineren Ordner suchen."],
          [
            "limited?match=exact",
            "search",
            "Diese Suche dauert zu lange",
            "Suche nach einem genaueren Namen, setze einen Filter oder suche in einem kleineren Ordner.",
          ],
          [
            "busy",
            "error",
            "Die Suche ist fehlgeschlagen",
            "Die Ablage ist mit anderen Suchen beschäftigt, du kannst es gleich erneut versuchen.",
          ],
        ]) {
          await show(tab, state!);
          await tab
            .locator(".k2b-placeholder")
            .filter({ hasText: words.at(-1)! })
            .waitFor();
          expect(await statePlaces(tab)).toEqual([{ motifs: 1, motif: motif!, words, centred: true }]);
        }
        expect(errors).toEqual([]);
      } finally {
        await tab.context().close();
      }
    });

  test("filter chips ask for the next search and keep the query; an empty filtered search offers to reset the filters", async () => {
    const { tab } = await open(desktop, "results");
    try {
      await tab.getByRole("button", { name: "Type" }).click();
      await tab.getByRole("menuitemradio", { name: "PDFs" }).click();
      expect(await requested(tab)).toMatchObject({ q: "rechnung", kind: "pdf" });
      await show(tab, "empty?kind=pdf&modified=week");
      await tab.getByText("You can reset the filters and keep your search.").waitFor();
      const filtered = tab.locator('.k2b-placeholder[data-state="no-results"]');
      expect(await filtered.locator('svg[data-name="filter"]').count()).toBe(1);
      const reset = filtered.getByRole("button", { name: "reset the filters", exact: true });
      expect(await reset.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
      await reset.click();
      const next = await requested(tab);
      expect(next).toMatchObject({ q: "rechnung" });
      expect(next.kind).toBeUndefined();
      expect(next.modified).toBeUndefined();
    } finally {
      await tab.context().close();
    }
  });

  test("a spent search budget explains itself and offers exact names; other failures offer a retry", async () => {
    const { tab } = await open(phone, "limited");
    try {
      expect(await tab.getByText("This search takes too long").isVisible()).toBe(true);
      // A failure shows no count of zero results.
      expect(await tab.locator(".filesv2-toolbar").textContent()).not.toContain("result");
      await tab.getByRole("button", { name: "search exact names" }).click();
      expect(await requested(tab)).toMatchObject({ q: "rechnung", exact: true });
      // The way back to the folder is the field itself; until the folder arrives, it keeps its words.
      await tab.getByRole("button", { name: "Clear search" }).click();
      expect(await requested(tab)).toBeNull();
      await show(tab, "error");
      await tab.getByText("The search failed").waitFor();
      const failure = tab.getByRole("alert").filter({ hasText: "The search failed" });
      expect(await failure.locator('svg[data-name="error"]').count()).toBe(1);
      await failure.getByRole("button", { name: "Try again" }).click();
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

// The regular Browser, including the details query, the tag editor and the exact search.
const tagBase = { id: "cloud:groups:nordlicht", name: "Team Nordlicht", area: "cloud", kind: "groups", stableIds: true };
const tagEntry = {
  path: "Rechnungen",
  name: "Rechnungen",
  resourceId: "n:example:folder",
  directory: true,
  size: 0,
  modified: "2026-03-01T10:00:00Z",
  actions: { write: true },
};

for (const [device, options] of [
  ["desktop", desktop],
  ["phone", phone],
] as const) {
  test(`${device}: shared tags load on demand, save one change, and open the result in its original folder`, async () => {
    const { tab, errors } = await open(options, "results", "de");
    tab.setDefaultTimeout(7500);
    try {
      const base = tagBase,
        entry = tagEntry;
      const changes: unknown[] = [];
      const searches: string[] = [];
      let denied = false;
      let attempts = 0;
      let first = true;
      await tab.route("**/api/filesv2/**", (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.pathname.endsWith("/entry")) {
          if (denied) return route.fulfill({ status: 404, json: { code: "not_found", message: "Nicht gefunden" } });
          return route.fulfill({ json: { base, entry, tags: ["Archiv"] } });
        }
        if (url.pathname.endsWith("/tags")) {
          if (req.method() === "POST") {
            changes.push(req.postDataJSON());
            if (denied) return route.fulfill({ status: 403, json: { code: "forbidden", message: "Kein Zugriff" } });
            if (first) {
              first = false;
              return route.fulfill({ status: 503, json: {} });
            }
            return route.fulfill({ json: { tags: changes.length === 2 ? ["Archiv", "Neue Rechnung"] : ["Neue Rechnung"] } });
          }
          const tag = url.searchParams.get("tag");
          if (!tag) {
            attempts++;
            return route.fulfill({ json: { suggestions: ["Frühling", "Archiv", "Jahresende"], items: [], next: null } });
          }
          searches.push(tag);
          const file = { ...entry, path: "Angebote/Plan.txt", name: "Plan.txt", resourceId: "n:example:plan", directory: false };
          return route.fulfill({
            json: url.searchParams.has("cursor")
              ? {
                  suggestions: [],
                  items: [
                    { base, entry: file },
                    { base, entry },
                  ],
                  next: null,
                }
              : { suggestions: [], items: [], next: "next" },
          });
        }
        return route.fulfill({ json: { base, path: "Rechnungen", entries: [], items: [], next: null } });
      });
      expect(await tab.locator(".filesv2-browser__header").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await showDetails(tab);
      const tags = tab.locator("[data-file-tags]");
      const edit = tags.getByRole("button", { name: "Tags bearbeiten" });
      await edit.waitFor();
      // The detail group already supplies the inset for the preview and properties.
      const edges = await tab.evaluate(() => {
        const labels = document.querySelector("[data-file-tags] > :first-child");
        const facts = document.querySelector(".filesv2-inspector-info");
        if (!(labels instanceof HTMLElement && facts instanceof HTMLElement)) throw new Error("Missing file details");
        return [labels.getBoundingClientRect().x, facts.getBoundingClientRect().x].map(Math.round);
      });
      expect(edges[0]).toBe(edges[1]);
      expect(attempts).toBe(0);
      await edit.click();
      const field = tags.getByRole("combobox");
      const done = tags.getByRole("button", { name: "Fertig", exact: true });
      await done.waitFor();
      await settled(tab);
      const edge = await done.evaluate((button) => {
        const field = button.closest('[data-k2-part="TagsInput"]');
        if (!field || !(button instanceof HTMLButtonElement)) return null;
        const bounds = field.getBoundingClientRect();
        const mark = button.getBoundingClientRect();
        return {
          trailing: mark.right <= bounds.right + 1 && mark.left >= bounds.left + bounds.width / 2,
          inside: mark.top + mark.height / 2 >= bounds.top && mark.top + mark.height / 2 <= bounds.bottom,
          icon: !!button.querySelector(".ti-check"),
          text: button.innerText.trim(),
        };
      });
      expect(edge).toEqual({ trailing: true, inside: true, icon: true, text: "" });
      await field.fill("Früh");
      await tab.getByText("Frühling", { exact: true }).filter({ visible: true }).first().waitFor();
      expect(attempts).toBe(1);
      expect(await field.evaluate((input) => document.activeElement === input)).toBeTrue();
      expect(changes).toEqual([]);
      await field.fill("Neue    Rechnung");
      // The check takes pending text first. Even a failed write leaves the editor and its retry action open.
      await done.click();
      await tags.getByText("Neue Rechnung", { exact: false }).first().waitFor();
      expect((await field.inputValue()).replace(/\s+/g, " ")).toBe("Neue Rechnung");
      await tags.getByRole("button", { name: "Erneut versuchen" }).click();
      await tags.getByText("Neue Rechnung", { exact: true }).first().waitFor();
      expect(await field.inputValue()).toBe("");
      expect(changes).toEqual([
        { tag: "Neue Rechnung", attached: true },
        { tag: "Neue Rechnung", attached: true },
      ]);
      await tags
        .getByRole("button", { name: /Archiv/ })
        .first()
        .click();
      await done.click();
      await edit.waitFor();
      expect(await edit.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(changes.at(-1)).toEqual({ tag: "Archiv", attached: false });
      await tags.getByRole("button", { name: "Neue Rechnung" }).click();
      const dialog = tab.getByRole("dialog", { name: "Nach Tag suchen" });
      // The first page may contain only entries that have since become unreadable. The cursor still continues.
      const result = dialog.getByRole("link", { name: /Plan.txt/ });
      await result.waitFor();
      expect(searches).toEqual(["Neue Rechnung", "Neue Rechnung"]);
      const href = new URL((await result.getAttribute("href")) ?? "", tab.url());
      expect(href.searchParams.get("path")).toBe("Angebote");
      expect(href.searchParams.get("file")).toBe("Angebote/Plan.txt");
      expect(await dialog.getByRole("link", { name: /Rechnungen/ }).getAttribute("href")).not.toContain("file=");
      expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await result.click();
      await dialog.waitFor({ state: "hidden" });
      expect(await tab.getAttribute("#root", "data-navigated")).toBe(href.pathname + href.search);
      await edit.click();
      denied = true;
      await field.fill("Geheim");
      await field.press("Enter");
      await tags.waitFor({ state: "hidden" });
      expect(await tab.getByText("Neue Rechnung", { exact: true }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await tab.context().close();
    }
  }, 60_000);
}

test("shared tags cannot be removed by entering an assigned label a second time", async () => {
  const { tab, errors } = await open(desktop, "results");
  try {
    const changes: unknown[] = [];
    await tab.route("**/api/filesv2/**", (route) => {
      const req = route.request();
      if (new URL(req.url()).pathname.endsWith("/entry"))
        return route.fulfill({ json: { base: tagBase, entry: tagEntry, tags: ["Archiv"] } });
      if (req.method() === "POST") {
        changes.push(req.postDataJSON());
        return route.fulfill({ json: { tags: ["Archiv", "Planung"] } });
      }
      return route.fulfill({ json: { suggestions: ["Frühling", "Archiv", "Jahresende"], items: [], next: null } });
    });
    await showDetails(tab);
    const tags = tab.locator("[data-file-tags]");
    await tags.getByRole("button", { name: "Edit tags" }).click();
    const field = tags.getByRole("combobox");
    await field.fill("Früh");
    await tab.getByText("Frühling", { exact: true }).filter({ visible: true }).first().waitFor();
    await field.fill("ARCHIV");
    await field.press("Enter");
    await field.fill("Planung");
    const done = tags.getByRole("button", { name: "Done", exact: true });
    await done.press("Enter");
    await tags.getByText("Planung", { exact: true }).first().waitFor();
    await done.press("Enter");
    await tags.getByRole("button", { name: "Edit tags" }).waitFor();
    expect(changes).toEqual([{ tag: "Planung", attached: true }]);
    expect(errors).toEqual([]);
  } finally {
    await tab.context().close();
  }
}, 60_000);

test("shared tags are searchable by readers after a failed lookup, without a write control or a request per letter", async () => {
  const { tab, errors } = await open(desktop, "results");
  try {
    const calls: string[] = [];
    await tab.route("**/api/filesv2/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith("/entry"))
        return route.fulfill({ json: { base: tagBase, entry: { ...tagEntry, actions: { write: false } }, tags: ["Archiv"] } });
      if (!url.pathname.endsWith("/tags")) return route.fulfill({ json: { items: [], next: null } });
      const tag = url.searchParams.get("tag");
      calls.push(req.method() + " " + (tag ?? "list"));
      if (calls.length === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { suggestions: tag ? [] : ["Archiv", "Jahresende"], items: [], next: null } });
    });
    await fromHeadMenu(tab, "Search by tag");
    const dialog = tab.getByRole("dialog", { name: "Search by tag" });
    await dialog.getByRole("button", { name: "Retry" }).click();
    await dialog.getByRole("button", { name: "Jahresende" }).waitFor();
    const input = dialog.getByRole("searchbox");
    await input.pressSequentially("arc");
    expect(await dialog.getByRole("button", { name: "Jahresende" }).count()).toBe(0);
    expect(calls).toEqual(["GET list", "GET list"]);
    await dialog.getByRole("button", { name: "Archiv" }).click();
    await dialog.getByText("No files or folders tagged “Archiv”.").waitFor();
    await tab.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await showDetails(tab);
    const tags = tab.locator("[data-file-tags]");
    await tags.getByRole("button", { name: "Archiv" }).waitFor();
    expect(await tags.getByRole("button").count()).toBe(1);
    expect(calls).toEqual(["GET list", "GET list", "GET Archiv"]);
    expect(errors).toEqual([]);
  } finally {
    await tab.context().close();
  }
}, 60_000);

test("shared tags continue a sparse suggestion page on demand and submit one selected spelling", async () => {
  const { tab, errors } = await open(phone, "results");
  tab.setDefaultTimeout(7500);
  try {
    const changes: unknown[] = [];
    const pages: (string | null)[] = [];
    await tab.route("**/api/filesv2/**", (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.endsWith("/entry")) return route.fulfill({ json: { base: tagBase, entry: tagEntry, tags: ["Archiv"] } });
      if (req.method() === "POST") {
        changes.push(req.postDataJSON());
        return route.fulfill({ json: { tags: ["Archiv", "Planung"] } });
      }
      if (!url.pathname.endsWith("/tags")) return route.fulfill({ json: { items: [], next: null } });
      const cursor = url.searchParams.get("cursor");
      pages.push(cursor);
      return route.fulfill({
        json: cursor
          ? { suggestions: ["ARCHIV", "Planung", "PLANUNG"], items: [], next: null }
          : { suggestions: [], items: [], next: "continue" },
      });
    });
    await showDetails(tab);
    const tags = tab.locator("[data-file-tags]");
    await tags.getByRole("button", { name: "Edit tags" }).click();
    const browse = tags.getByRole("button", { name: "Browse tags" });
    await browse.waitFor();
    expect(pages).toEqual([null]);
    await browse.click();
    const dialog = tab.getByRole("dialog", { name: "Browse tags" });
    await dialog.getByRole("button", { name: /^Planung$/i }).click();
    await tags.getByText("Planung", { exact: true }).first().waitFor();
    expect(pages).toEqual([null, "continue"]);
    expect(changes).toEqual([{ tag: "Planung", attached: true }]);
    expect(errors).toEqual([]);
  } finally {
    await tab.context().close();
  }
}, 60_000);
