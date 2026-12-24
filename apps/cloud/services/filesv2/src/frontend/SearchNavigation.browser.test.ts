import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, BrowserContextOptions, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import { demoDirectory, fixture } from "./Pagination.browser-fixture";

// The real Files workspace and its navigation coordinator decide how long a search the field sent stays its own:
// words typed while it is on its way stay when it arrives, and a navigation that replaces it (Back) shows its own words.
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: fixture });
  browser = await launchBrowser();
}, 30000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const FIELD = ".filesv2-search input";
const devices: [string, BrowserContextOptions][] = [
  ["390 px", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" }],
  ["1280 px", { viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" }],
];
type Typed = { value: string; caret: number };

/** Search answers and folder reads; while held, each waits until the test lets them all through. */
const lists = async (tab: Page) => {
  const held: (() => void)[] = [];
  let holding = false;
  let arrived = Promise.withResolvers<void>();
  const wait = () =>
    holding
      ? new Promise<void>((release) => {
          held.push(release);
          arrived.resolve();
        })
      : Promise.resolve();
  await tab.route("**/api/filesv2/bases/demo/search?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const query = params.get("q") ?? "";
    const path = params.get("path") ?? "";
    const directory = demoDirectory();
    if (query === "angebot" && !path) {
      directory.items[0] = { ...directory.items[0]!, name: "Angebote", path: "Angebote", directory: true };
    }
    await wait();
    await route
      .fulfill({ json: { ...directory, path, next: null, query, scope: "tree", total: 3, truncated: false } })
      .catch(() => undefined);
  });
  await tab.route("**/api/filesv2/bases/demo/entries?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("type") !== "directories") {
      await wait();
      if (params.get("path") === "Angebote") {
        await route.fulfill({ json: { ...demoDirectory(), path: "Angebote", next: null } }).catch(() => undefined);
        return;
      }
    }
    await route
      .fetch()
      .then((response) => route.fulfill({ response }))
      .catch(() => undefined);
  });
  return {
    hold: () => {
      holding = true;
      arrived = Promise.withResolvers<void>();
    },
    /** Resolves once a read is held. */
    arrived: () => arrived.promise,
    release: () => {
      holding = false;
      for (const release of held.splice(0)) release();
    },
  };
};

/** The field holds what was typed, the caret where it was typed, the focus, and is the same element. */
const expectTyped = async (tab: Page, typed: Typed, step: string) => {
  const state = await tab.evaluate((selector) => {
    const { input } = (window as unknown as { searchProbe: { input: HTMLInputElement } }).searchProbe;
    return {
      focused: document.activeElement === input,
      same: document.querySelector(selector) === input,
      value: input.value,
      start: input.selectionStart,
    };
  }, FIELD);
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
/** Sends words with Enter and waits until their search is the page. */
const search = async (tab: Page, words: string) => {
  await tab.locator(FIELD).fill(words);
  await tab.locator(FIELD).press("Enter");
  await tab.waitForFunction((query) => new URL(location.href).searchParams.get("q") === query, words);
};
/** Fills the field, sends it and remembers the element, with the caret at the end of the words. */
const send = async (tab: Page, words: string): Promise<Typed> => {
  await tab.locator(FIELD).fill(words);
  await tab.locator(FIELD).press("Enter");
  await tab.evaluate((selector) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    Object.assign(window, { searchProbe: { input } });
  }, FIELD);
  return { value: words, caret: words.length };
};
const open = async (options: BrowserContextOptions) => {
  const context = await browser.newContext(options);
  const tab = await context.newPage();
  const errors = pageErrors(tab);
  const answers = await lists(tab);
  await tab.goto(new URL("/app/filesv2?base=demo", server.url).href);
  await tab.getByRole("button", { name: "In diesem Ordner suchen" }).filter({ visible: true }).click();
  await tab.locator(FIELD).waitFor();
  return { context, tab, errors, answers };
};

for (const [device, options] of devices) {
  test(`${device}: empty results for a long file name keep the name and the way back in view`, async () => {
    const { context, tab, errors } = await open(options);
    try {
      // The name must also survive the message formatting literally, including the replacement token $&.
      const query = "Kundenrechnungen".repeat(10) + "_$&.pdf";
      await tab.route("**/api/filesv2/bases/demo/search?**", (route) =>
        route.fulfill({ json: { ...demoDirectory(), items: [], next: null, query, scope: "tree", total: 0, truncated: false } }),
      );
      await search(tab, query);
      const empty = tab.locator('.k2b-placeholder[data-state="no-results"]');
      await empty.locator('svg[data-name="search"]').waitFor();
      const history = empty.getByRole("button", { name: "im Verlauf suchen", exact: true });
      expect(await history.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
      const title = empty.locator(".k2b-placeholder__title");
      await title.waitFor();
      expect(await title.textContent()).toContain(query);
      expect(await empty.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await tab.getByRole("button", { name: "Suche zurücksetzen" }).press("Enter");
      await tab.waitForURL((url) => !url.searchParams.has("q"));
      expect(await tab.locator(FIELD).inputValue()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);

  test(`${device}: words typed after emptying a search stay when the folder arrives`, async () => {
    const { context, tab, errors, answers } = await open(options);
    try {
      await search(tab, "rechnung");
      answers.hold();
      const typed = await send(tab, "");
      await answers.arrived();
      await typeKeys(tab, typed, "plan");
      answers.release();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("q"));
      await tab.waitForFunction(() => document.querySelectorAll(".filesv2-list__row:not(.filesv2-list__row--virtual)").length === 3);
      await expectTyped(tab, typed, "after the folder arrived");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);

  test(`${device}: words typed after Clear stay when the folder arrives`, async () => {
    const { context, tab, errors, answers } = await open(options);
    try {
      await search(tab, "rechnung");
      answers.hold();
      const clear = tab.getByRole("button", { name: "Suche zurücksetzen" });
      await (options.hasTouch ? clear.tap() : clear.click());
      await answers.arrived();
      await tab.locator(FIELD).focus();
      await tab.evaluate((selector) => Object.assign(window, { searchProbe: { input: document.querySelector(selector) } }), FIELD);
      const typed: Typed = { value: "", caret: 0 };
      await expectTyped(tab, typed, "after Clear");
      await typeKeys(tab, typed, "plan");
      answers.release();
      await tab.waitForFunction(() => !new URL(location.href).searchParams.has("q"));
      await tab.waitForFunction(() => document.querySelectorAll(".filesv2-list__row:not(.filesv2-list__row--virtual)").length === 3);
      await expectTyped(tab, typed, "after the folder arrived");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);

  test(`${device}: Back while a sent search is on its way shows Back's own words`, async () => {
    const { context, tab, errors, answers } = await open(options);
    try {
      const length = await tab.evaluate(() => history.length);
      await search(tab, "angebot");
      expect(await tab.evaluate(() => history.length)).toBe(length);
      // A folder opens a new history entry. Changing the words within it replaces just that entry.
      await tab.locator(".filesv2-list__row").filter({ hasText: "Angebote" }).first().press("Enter");
      await tab.waitForURL((url) => url.searchParams.get("path") === "Angebote");
      expect(await tab.evaluate(() => history.length)).toBe(length + 1);
      await search(tab, "rechnung");
      expect(await tab.evaluate(() => history.length)).toBe(length + 1);
      answers.hold();
      // The same search words as the previous entry, but in the new folder.
      const typed = await send(tab, "angebot");
      await answers.arrived();
      await typeKeys(tab, typed, " neu");
      // Back replaces the sent search before it arrives; the page that comes is Back's, with Back's words
      await tab.goBack();
      answers.release();
      await tab.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.value === "angebot", FIELD);
      expect(new URL(tab.url()).searchParams.get("q")).toBe("angebot");
      expect(new URL(tab.url()).searchParams.get("path") ?? "").toBe("");
      await tab.goForward();
      await tab.waitForFunction((selector) => document.querySelector<HTMLInputElement>(selector)?.value === "rechnung", FIELD);
      expect(new URL(tab.url()).searchParams.get("path")).toBe("Angebote");
      expect(new URL(tab.url()).searchParams.get("q")).toBe("rechnung");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);
}
