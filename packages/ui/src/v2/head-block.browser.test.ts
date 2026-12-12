import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-head-block.client";
import type { Kind } from "../../test/v2-head-block.fixture";
import { measureV2Layout } from "./testing";

// Look rules 30 and 31 (Valentin 27.11.): a pane's head and its status row are one block, with one line under it and no
// line between its rows; where the pane is wide (1080 px and more), or the head holds actions only, they stand in one
// row. The head's search is its symbol on every width and opens in place when pressed. And a row of one line keeps its
// height when it carries a deed beside its time. All of it is decided while the parts are made: the server's page and
// the live one show the same. The window is set like Cloud's shell, 66 px beside the workspace.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0 0 0 66px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: (kind: Kind) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-head-block-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-head-block.server.tsx", "ssr"));
  ({ render: server } = (await import(serverFile)) as { render: typeof server });
  [client, browser] = await Promise.all([bundleV2Entry("v2-head-block.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** The page as the server sent it; with `live` hydrated over it, which fails on any node the client makes differently. */
const withPage = async (width: number, kind: Kind, live: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  const { html, script } = server(kind);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    if (live) {
      await page.addScriptTag({ content: `window.__k2HeadBlockKind = ${JSON.stringify(kind)};` });
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

type Box = { x: number; y: number; width: number; height: number };
const boxOf = (page: Page, selector: string): Promise<Box | null> =>
  page.evaluate((selector) => {
    const found = document.querySelector(selector)?.getBoundingClientRect();
    return found
      ? { x: Math.round(found.x), y: Math.round(found.y), width: Math.round(found.width), height: Math.round(found.height) }
      : null;
  }, selector);
const middle = (box: Box | null) => (box ? box.y + box.height / 2 : Number.NaN);
/**
 * The baseline of the words of each part in sight (the first one per selector; parts with no words, such as an icon
 * button on the phone, are left out). A text box's bottom moves with its font size, so a zero-size inline-block after
 * the first words marks where they stand; both stand in a span of their own for the measure, so a flex parent (a
 * button) does not make the mark an item of its own.
 */
const baselines = (page: Page, selectors: string[]) =>
  page.evaluate((selectors) => {
    const found: { part: string; words: string; y: number }[] = [];
    for (const selector of selectors) {
      const part = [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length > 0);
      const walker = part && document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      // words a screen reader reads but the eye does not (an icon button's label on the phone, 1 px) do not count
      const seen = (node: Node) => {
        for (let up = node.parentElement; up && up !== part!.parentElement; up = up.parentElement) {
          const box = up.getBoundingClientRect();
          if (box.width <= 1 || box.height <= 1) return false;
        }
        return true;
      };
      let text = walker?.nextNode();
      while (text && !(text.textContent?.trim() && seen(text))) text = walker!.nextNode();
      if (!text) continue;
      const wrap = document.createElement("span");
      const mark = document.createElement("span");
      mark.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
      text.parentNode!.replaceChild(wrap, text);
      wrap.append(text, mark);
      found.push({ part: selector, words: text.textContent!.trim(), y: Math.round(mark.getBoundingClientRect().bottom * 10) / 10 });
      wrap.replaceWith(text);
    }
    return found;
  }, selectors);

/** Lines across the head block (a control's frame is no line): the head's, the status row's, the block's own. */
const linesOf = (page: Page) =>
  page.evaluate(() => {
    const block = document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"]');
    if (!block) throw new Error("no head");
    const pane = block.parentElement!.getBoundingClientRect();
    return [block, ...block.querySelectorAll<HTMLElement>("*")].filter((element) => {
      const style = getComputedStyle(element);
      const drawn = style.display !== "contents" && parseFloat(style.borderBottomWidth) > 0 && style.borderBottomStyle !== "none";
      return drawn && element.getBoundingClientRect().width >= pane.width * 0.8;
    }).length;
  });

const path = '.k2-pane > [data-slot="head"] [data-k2-part="Path"]';
const filter = '.k2-pane > [data-slot="head"] [data-slot="status"] .k2-status-lead';
const search = '.k2-pane > [data-slot="head"] .k2-input[data-search]';

describe("a pane's head and its status row are one block", () => {
  // The fixture has no sidebar: its pane is the window less the shell's 66 px. A real app's pane also gives the
  // sidebar its 248 px and the line beside it: 1125 px in a window of 1440 (the approved mockups' list heads stand in
  // one row there), 1051 px in one of 1366. 1191 and 1117 px of window give this fixture those panes.
  for (const live of [false, true])
    for (const [width, oneRow] of [
      [390, false],
      [1024, false],
      [1117, false],
      [1191, true],
      [1440, true],
      [1920, true],
    ] as const)
      test(`with a path at ${width}px ${oneRow ? "in one row" : "in two rows"} (${live ? "hydrated" : "server"})`, async () => {
        await withPage(width, "path", live, async (page) => {
          const gap = middle(await boxOf(page, filter)) - middle(await boxOf(page, path));
          // one row of the quiet head's 48 px and the block's line (#5898)
          if (oneRow) expect(Math.abs(gap)).toBeLessThan(4);
          if (oneRow) expect((await boxOf(page, '.k2-pane > [data-slot="head"] > .k2-bar'))?.height).toBe(49);
          // two rows: the status row under the head; from 768 px close together (a head of 48 px over a row of 44)
          else expect(gap).toBeGreaterThan(30);
          if (!oneRow && width >= 1024) expect(gap).toBeLessThan(52);
          expect(await linesOf(page)).toBe(1);
          if (width > 390) expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
        });
      });

  for (const width of [390, 1440])
    test(`a head of actions only shares the status row's row at ${width}px`, async () => {
      await withPage(width, "actions", true, async (page) => {
        expect(Math.abs(middle(await boxOf(page, search)) - middle(await boxOf(page, filter)))).toBeLessThan(8);
        expect(await linesOf(page)).toBe(1);
      });
    });

  // #4373: the main action the floating button repeats (`Button floats`) leaves the head on the phone; the block and
  // the head search stay as they are, on the server's page and the live one
  for (const live of [false, true])
    for (const width of [390, 1440])
      test(`with the floating button's twin at ${width}px (${live ? "hydrated" : "server"})`, async () => {
        await withPage(width, "floats", live, async (page) => {
          const twin = page.locator('.k2-pane > [data-slot="head"] .k2-bar-end > [data-floats]');
          expect(await twin.isVisible()).toBe(width > 390);
          expect(await page.locator('.k2-pane > [data-slot="head"]').getAttribute("data-block")).toBe("");
          expect((await boxOf(page, search))?.width).toBe(36);
          expect(await page.locator(search).getAttribute("data-head-search")).toBe("");
          expect(await linesOf(page)).toBe(1);
          const gap = middle(await boxOf(page, filter)) - middle(await boxOf(page, path));
          if (width > 390) {
            // one row, and nothing folds beside the twin
            expect(Math.abs(gap)).toBeLessThan(4);
            expect(await page.locator('.k2-pane > [data-slot="head"] .k2-bar-fold:not([hidden])').count()).toBe(0);
          } else expect(gap).toBeGreaterThan(30);
        });
      });
});

// A head with tabs takes the tabs' height on the phone; in a block that height cut the toolbar's row, which then lay over
// the pane's first row (gateway-ops Läufe, 28.11.). The block keeps both rows, and the content starts under it.
describe("a head with tabs above a toolbar", () => {
  for (const live of [false, true])
    for (const width of [390, 1440])
      test(`keeps the toolbar's row in the block at ${width}px (${live ? "hydrated" : "server"})`, async () => {
        await withPage(width, "tabs", live, async (page) => {
          // the head slot is display: contents; its bar is the block's box
          const block = await boxOf(page, '.k2-pane > [data-slot="head"] > .k2-bar');
          const tabs = await boxOf(page, '.k2-pane > [data-slot="head"] .k2-tabs-nav');
          const lead = await boxOf(page, filter);
          const first = await boxOf(page, ".k2-pane .k2-list > *");
          if (!block || !tabs || !lead || !first) throw new Error("the fixture lacks a part");
          // the toolbar stands in the block, under the tabs where they do not share a row, and nothing lies over the list
          expect(lead.y + lead.height).toBeLessThanOrEqual(block.y + block.height);
          if (width === 390) expect(lead.y).toBeGreaterThanOrEqual(tabs.y + tabs.height - 1);
          expect(first.y).toBeGreaterThanOrEqual(block.y + block.height - 1);
          expect(await linesOf(page)).toBe(1);
        });
      });

  // Valentin 28.11. (gateway-ops Läufe): "jetzt kleben die Tabs direkt am Filter … da muss schon ein Gap sein". Where
  // the toolbar stands under the tabs, 8 px (the v2 spacing step) stand between the tabs' line and the toolbar's first
  // control; the block grows by them from the first render. Where the pane is 1200 px wide both share one row.
  for (const live of [false, true])
    for (const [width, rows] of [
      [390, 2],
      [1024, 2],
      [1440, 1],
    ] as const)
      test(`keeps a gap between the tabs and the toolbar at ${width}px (${live ? "hydrated" : "server"})`, async () => {
        await withPage(width, "tabs", live, async (page) => {
          const tabs = await boxOf(page, '.k2-pane > [data-slot="head"] .k2-tabs-nav');
          const control = await boxOf(page, '.k2-pane > [data-slot="head"] [data-slot="status"] .k2-btn');
          if (!tabs || !control) throw new Error("the fixture lacks a part");
          if (rows === 2) {
            const gap = control.y - (tabs.y + tabs.height);
            expect(gap).toBeGreaterThanOrEqual(8);
            expect(gap).toBeLessThanOrEqual(12);
          } else expect(Math.abs(middle(control) - middle(tabs))).toBeLessThan(8);
          expect(await linesOf(page)).toBe(1);
        });
      });
});

describe("a line of state under a head is no toolbar", () => {
  for (const width of [1440, 1920])
    test(`a plain bar under the head keeps its own row and line at ${width}px`, async () => {
      await withPage(width, "state", true, async (page) => {
        expect(await page.locator('.k2-pane > [data-slot="head"]').getAttribute("data-block")).toBeNull();
        const head = await boxOf(page, '.k2-pane > [data-slot="head"] > .k2-bar');
        const state = await boxOf(page, '.k2-pane > [data-slot="status"] > .k2-bar');
        expect(state!.y).toBeGreaterThanOrEqual(head!.y + head!.height);
      });
    });
});

describe("the head's bar stays one box with the toolbar in it", () => {
  for (const width of [1024, 1440, 1920])
    test(`with room, nothing folds into "…" at ${width}px, neither the head's end nor its path`, async () => {
      await withPage(width, "path", true, async (page) => {
        for (const name of ["Teilen", "Laden"])
          expect(await page.locator('.k2-pane > [data-slot="head"] .k2-bar-end').getByRole("button", { name }).isVisible()).toBe(true);
        expect(await page.locator('.k2-pane > [data-slot="head"] .k2-bar-fold:not([hidden])').count()).toBe(0);
        // the start takes its room in the block's grid: the path shows its places, not "…"
        expect(await page.locator(path).getAttribute("data-fold")).toBe("0");
        expect(await page.locator(path).getByRole("link", { name: "Alle Ablagen" }).isVisible()).toBe(true);
      });
    });

  // the narrow room: 768 px of a desktop window of 1024 px, a column beside the page (the panel) takes the rest
  test('a long path folds into "…" where the pane is narrow and unfolds when the room comes back', async () => {
    await withPage(1024, "longPath", true, async (page) => {
      const beside = (px: number) =>
        page.evaluate((px) => {
          document.getElementById("root")!.style.right = `${px}px`;
        }, px);
      await beside(256);
      await page.waitForFunction((path) => document.querySelector(path)?.getAttribute("data-fold") !== "0", path);
      await settled(page);
      const fold = () => page.locator(path).getAttribute("data-fold");
      expect(await fold()).not.toBe("0");
      expect(await page.locator(path).getByRole("button", { name: "Weitere Orte" }).isVisible()).toBe(true);
      // in one row the start's column is as wide as what it holds: the path asks for its whole width, not its folded one
      await beside(0);
      await page.setViewportSize({ width: 1920, height: 800 });
      await page.waitForFunction((path) => document.querySelector(path)?.getAttribute("data-fold") === "0", path);
      await settled(page);
      expect(await fold()).toBe("0");
      for (const name of ["Alle Ablagen", "Werkstatt", "Lager Nord", "Angebote", "Kunden 2027", "Ausschreibung"])
        expect(await page.locator(path).getByRole("link", { name }).isVisible()).toBe(true);
      // and folds again when the room goes
      await page.setViewportSize({ width: 1024, height: 800 });
      await beside(256);
      await page.waitForFunction((path) => document.querySelector(path)?.getAttribute("data-fold") !== "0", path);
      expect(await fold()).not.toBe("0");
    });
  });

  // In two rows the toolbar stands under the head's end but between start and end in the page: `reading-flow` lets
  // Chromium follow the rows (WebKit and Firefox do not know it yet and go start, toolbar, end).
  for (const [width, order] of [
    [1024, "path, the head's actions, then the toolbar"],
    [1920, "path, toolbar, then the head's actions"],
  ] as const)
    test(`the Tab key goes as the eye does at ${width}px: ${order}`, async () => {
      await withPage(width, "path", true, async (page) => {
        await page.locator('.k2-pane > [data-slot="head"] [data-k2-part="Path"] a').first().focus();
        // where each control ends on the screen (an open search grows to the left over its place, its end stays)
        const places: { x: number; y: number; name: string }[] = [];
        for (let step = 0; step < 7; step++) {
          await settled(page);
          places.push(
            await page.evaluate(() => {
              const active = document.activeElement!;
              const box = (active.closest(".k2-input") ?? active).getBoundingClientRect();
              return {
                x: Math.round(box.right),
                y: Math.round(box.top + box.height / 2),
                name: active.textContent || active.getAttribute("aria-label") || "",
              };
            }),
          );
          await page.keyboard.press("Tab");
        }
        // each next control stands to the right in the same row, or in a row further down
        const back = places.slice(1).filter((place, at) => {
          const before = places[at]!;
          return !(place.y > before.y + 12 || (Math.abs(place.y - before.y) <= 12 && place.x > before.x));
        });
        if (browserName === "webkit" && width === 1024) {
          // the known gap: WebKit has no `reading-flow` yet and goes as the page does, start, toolbar, end; this turns
          // red once it follows the rows, and the case joins the others
          expect(places.map((place) => place.name)).toEqual(["Alle Ablagen", "Filter", "Name", "Suchen", "Teilen", "Laden", "Neu"]);
          return;
        }
        expect(back).toEqual([]);
      });
    });
});

/**
 * What the eye sees of the open search: every point across its field, every 8 px at its middle, shows the field itself,
 * nothing cut or lying over it; and every control of the head beside it is in sight where it stands.
 */
const sightOf = (page: Page) =>
  page.evaluate((search) => {
    const box = document.querySelector(search)!;
    const field = box.getBoundingClientRect();
    const hidden: string[] = [];
    for (let x = Math.ceil(field.left) + 1; x < field.right - 1; x += 8) {
      const hit = document.elementFromPoint(x, field.top + field.height / 2);
      if (!hit || !box.contains(hit)) hidden.push(`${Math.round(x)}: ${hit?.className || hit?.tagName || "nothing"}`);
    }
    const covered = [...document.querySelectorAll<HTMLElement>('.k2-pane > [data-slot="head"] .k2-btn')]
      .filter((button) => button.checkVisibility({ visibilityProperty: true }))
      .filter((button) => {
        const place = button.getBoundingClientRect();
        const hit = document.elementFromPoint(place.left + place.width / 2, place.top + place.height / 2);
        return !(hit && button.contains(hit));
      })
      .map((button) => button.textContent || button.getAttribute("aria-label"));
    return { width: Math.round(field.width), hidden, covered };
  }, search);

describe("the head's search is its symbol on every width", () => {
  for (const width of [1024, 1440])
    test(`at ${width}px it opens over its place when pressed, keeps its words in the row, and folds back when empty`, async () => {
      await withPage(width, "path", true, async (page) => {
        const field = page.locator(`${search} > input`);
        expect((await boxOf(page, search))?.width).toBe(36);
        // the folded symbol names itself under the pointer (its box, which the field covers)
        expect(await page.locator(search).getAttribute("title")).toBe("Suchen");
        // pressed: a short overlay that grows to the left over its place, whole in sight; nothing beside it moves or folds
        const neighbours = () =>
          Promise.all([
            boxOf(page, '.k2-pane > [data-slot="head"] .k2-bar-end > .k2-btn:nth-of-type(1)'),
            boxOf(page, '.k2-pane > [data-slot="head"] .k2-bar-end > .k2-btn:nth-of-type(3)'),
            boxOf(page, filter),
          ]);
        const before = await neighbours();
        await field.click();
        await settled(page);
        expect((await sightOf(page)).width).toBe(184);
        expect((await sightOf(page)).hidden).toEqual([]);
        expect(await neighbours()).toEqual(before);
        await field.fill("Angebot");
        await settled(page);
        expect(await neighbours()).toEqual(before);
        // left with its words: it takes its width in the row, whole in sight, and every control beside it too
        await page.keyboard.press("Tab");
        await settled(page);
        expect(await sightOf(page)).toEqual({ width: 184, hidden: [], covered: [] });
        // emptied, it folds back to its symbol
        await field.fill("");
        await page.keyboard.press("Tab");
        await settled(page);
        expect((await boxOf(page, search))?.width).toBe(36);
      });
    });

  test("Escape leaves it on the desktop and keeps its words, unless the app takes Escape", async () => {
    await withPage(1440, "path", true, async (page) => {
      const field = page.locator(`${search} > input`);
      await field.click();
      await field.fill("Angebot");
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await field.evaluate((input) => document.activeElement === input)).toBe(false);
      expect(await field.inputValue()).toBe("Angebot");
      expect(await sightOf(page)).toEqual({ width: 184, hidden: [], covered: [] });
      // empty, Escape folds it back to its symbol
      await field.click();
      await field.fill("");
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await field.evaluate((input) => document.activeElement === input)).toBe(false);
      expect((await boxOf(page, search))?.width).toBe(36);
    });
  });

  test('"/" opens it where nobody types', async () => {
    await withPage(1440, "path", true, async (page) => {
      await page.locator("body").click({ position: { x: 600, y: 500 } });
      await page.keyboard.press("/");
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.closest(".k2-input[data-search]") !== null)).toBe(true);
      expect((await sightOf(page)).width).toBe(184);
    });
  });

  test('"/" counts with AltGr, not while a key composes or a menu stands open', async () => {
    await withPage(1440, "path", true, async (page) => {
      const slash = (init: { ctrlKey?: boolean; altKey?: boolean; modifierAltGraph?: boolean }, from?: string, keyCode?: number) =>
        page.evaluate(
          ({ init, from, keyCode }) => {
            (document.activeElement as HTMLElement | null)?.blur();
            const target = from ? document.querySelector<HTMLElement>(from)! : document.body;
            if (from) {
              target.setAttribute("aria-expanded", "true");
              target.focus();
            }
            const event = new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true, ...init });
            if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
            target.dispatchEvent(event);
            const opened = document.activeElement?.closest(".k2-input[data-search]") !== null;
            if (from) target.removeAttribute("aria-expanded");
            return opened;
          },
          { init, from, keyCode },
        );
      // AltGr is Ctrl+Alt on Windows (German: AltGr+7 is "{", but other layouts type "/" with it)
      expect(await slash({ ctrlKey: true, altKey: true, modifierAltGraph: true })).toBe(true);
      expect(await slash({ ctrlKey: true, altKey: true })).toBe(false);
      // an IME composes
      expect(await slash({}, undefined, 229)).toBe(false);
      // a control whose menu stands open keeps its keys
      expect(await slash({}, '.k2-pane > [data-slot="head"] .k2-bar-end > .k2-btn:nth-of-type(1)')).toBe(false);
      expect(await slash({})).toBe(true);
    });
  });

  for (const live of [false, true])
    test(`words from the address keep it open on the server's page alone and after it (${live ? "hydrated" : "server"})`, async () => {
      await withPage(1440, "filled", live, async (page) => {
        expect(await sightOf(page)).toEqual({ width: 184, hidden: [], covered: [] });
        expect(await page.locator(`${search} > input`).inputValue()).toBe("Angebot");
        if (!live) return;
        // a caller that empties the field itself: it folds once the focus leaves
        await page.locator(`${search} > input`).focus();
        await page.evaluate(() => {
          (document.querySelector(".k2-input[data-search] > input") as HTMLInputElement).value = "";
        });
        await page.keyboard.press("Tab");
        await settled(page);
        expect((await boxOf(page, search))?.width).toBe(36);
      });
    });

  test("a search with more at its end (a filter, as Mail's) keeps its field from 768 px", async () => {
    await withPage(1440, "withEnd", true, async (page) => {
      expect((await boxOf(page, search))?.width).toBe(184);
      expect(await page.getByRole("button", { name: "Filter der Suche" }).isVisible()).toBe(true);
    });
  });

  for (const live of [false, true])
    test(`a search inside its end is no head search (${live ? "hydrated" : "server"})`, async () => {
      await withPage(1440, "nested", live, async (page) => {
        const marks = () =>
          page.evaluate((search) => {
            const [own, nested] = [...document.querySelectorAll(search)];
            const of = (box: Element | undefined) =>
              box ? [box.hasAttribute("data-head-search"), box.getAttribute("title"), box.hasAttribute("data-filled")] : null;
            return { own: of(own), nested: of(nested) };
          }, search);
        expect(await marks()).toEqual({ own: [true, "Suchen", false], nested: [false, null, false] });
        if (!live) return;
        // its keys are its own: typing fills only it, and Escape is the browser's (it clears the words), the focus stays
        const inner = page.getByRole("searchbox", { name: "Im Filter suchen" });
        await inner.focus();
        await page.keyboard.type("Rechnung");
        expect(await marks()).toEqual({ own: [true, "Suchen", false], nested: [false, null, false] });
        await page.keyboard.press("Escape");
        await settled(page);
        expect(await inner.evaluate((input) => document.activeElement === input)).toBe(true);
      });
    });
});

// A head row that carries only actions wastes a row and leaves its top left empty (Valentin 05.12.): the measure reports
// it, so a screen moves the actions into its pane's head, where the status row joins them in one row (`actions` above).
describe("a workspace head of actions only above a pane's toolbar", () => {
  for (const width of [390, 1024, 1440])
    test(`keeps the page whole and is reported at ${width}px`, async () => {
      await withPage(width, "workspace", true, async (page) => {
        expect(await page.locator(".k2-status-lead").isVisible()).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const problems = (await measureV2Layout(page, { root: "#root" })).problems;
        expect(problems.filter((problem) => problem.startsWith("a head row carries only actions"))).toHaveLength(1);
      });
    });
  for (const width of [390, 1440])
    test(`the pane's head of actions only beside its status row is no finding at ${width}px`, async () => {
      await withPage(width, "actions", true, async (page) => {
        const problems = (await measureV2Layout(page, { root: "#root" })).problems;
        expect(problems.filter((problem) => problem.startsWith("a head row carries only actions"))).toEqual([]);
      });
    });
  // what counts is what shows (sol review of #5791): a start with nothing in sight, and a head whose one action floats
  for (const width of [390, 1440])
    test(`a start with nothing in sight beside a lone × is reported at ${width}px`, async () => {
      await withPage(width, "emptyStart", true, async (page) => {
        const problems = (await measureV2Layout(page, { root: "#root" })).problems;
        expect(problems.filter((problem) => problem.startsWith('a head row carries only actions ("Schließen")'))).toHaveLength(1);
      });
    });
  test("a head whose one action floats away leaves an empty row on the phone, which is reported", async () => {
    await withPage(390, "floatsOnly", true, async (page) => {
      const problems = (await measureV2Layout(page, { root: "#root" })).problems;
      expect(problems.filter((problem) => problem.startsWith("an empty head row stands"))).toHaveLength(1);
    });
    await withPage(1440, "floatsOnly", true, async (page) => {
      const problems = (await measureV2Layout(page, { root: "#root" })).problems;
      expect(problems.filter((problem) => problem.startsWith('a head row carries only actions ("Neu")'))).toHaveLength(1);
    });
  });
});

// "+ Filter" in the title row until a filter is set (Valentin 28.11., 05.12.): a FilterBar with nothing set beside the
// list's StatusRow ends that row, under no head and before a head's one action (#5792); once a filter is set its
// statements take a row under it, and the status row and the head's action stay where they stood.
describe("a FilterBar beside its StatusRow", () => {
  const lead = ".k2-status-lead";
  const add = ".k2-fbar";
  const deed = '.k2-pane > [data-slot="head"] .k2-bar-end .k2-btn';
  for (const [quiet, set, withHead] of [
    ["pairQuiet", "pairSet", false],
    ["pairHeadQuiet", "pairHeadSet", true],
  ] as const)
    for (const live of [false, true])
      for (const width of [390, 1024, 1440])
        test(`${withHead ? "under a head of one action" : "under no head"} at ${width}px: one row while nothing is set (${live ? "hydrated" : "server"})`, async () => {
          let before: { lead: Box | null; deed: Box | null } | undefined;
          await withPage(width, quiet, live, async (page) => {
            const row = await boxOf(page, lead);
            const filter = await boxOf(page, add);
            // "+ Filter" stands in the status row's row, after its lead, before the head's action
            expect(Math.abs(middle(filter) - middle(row))).toBeLessThan(4);
            expect(filter!.x).toBeGreaterThan(row!.x + row!.width);
            if (withHead) expect((await boxOf(page, deed))!.x).toBeGreaterThanOrEqual(filter!.x + filter!.width - 0.5);
            // one baseline in the row: the words of each deed in sight ("+ Filter", the head's action) stand on the lead's
            const lines = await baselines(page, [lead, `${add} .k2-fbar-add`, deed]);
            for (const line of lines.slice(1))
              expect({ width, lead: lines[0], line, off: Math.abs(line.y - lines[0]!.y) <= 1 }).toEqual({
                width,
                lead: lines[0],
                line,
                off: true,
              });
            // the count is the lead's, never said twice in the row
            await page.locator(`${add} .k2-fbar-results`).waitFor({ state: "hidden" });
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
            before = { lead: row, deed: withHead ? await boxOf(page, deed) : null };
          });
          await withPage(width, set, live, async (page) => {
            // the statements (on the phone their count) take a row under the status row, which stays where it stood, with
            // the head's action
            expect(middle(await boxOf(page, add)) - middle(await boxOf(page, lead))).toBeGreaterThan(30);
            // where it stands; its words may take the room the quiet "+ Filter" took (a lead is cut with "…" where short)
            const now = await boxOf(page, lead);
            expect({ x: now?.x, y: now?.y }).toEqual({ x: before!.lead?.x, y: before!.lead?.y });
            if (withHead) expect(await boxOf(page, deed)).toEqual(before!.deed);
            expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
          });
        });
  test('"+ Filter" in a row of its own above the status row is reported', async () => {
    await withPage(1440, "pairQuiet", true, async (page) => {
      // the pair as it stood before: the status place without a box, its two bars one under the other
      await page.evaluate(() =>
        document.querySelector<HTMLElement>('.k2-slot[data-slot="status"]')!.style.setProperty("display", "contents", "important"),
      );
      const heads = (await measureV2Layout(page, { root: "#root" })).heads;
      expect(heads).toEqual([
        'a quiet FilterBar ("+ Filter", nothing set) stands in a row of its own above "3 Mails"; while nothing is set it ends that row',
      ]);
    });
  });
});

describe("a row of one line keeps its height beside its deed", () => {
  test("on the desktop the time stands before the deed, in the same line as every row's", async () => {
    await withPage(1440, "rows", true, async (page) => {
      const rows = await page.locator(".k2-list > .k2-row").evaluateAll((elements) =>
        elements.map((row) => {
          const box = (selector: string) => row.querySelector(selector)?.getBoundingClientRect() ?? null;
          const time = box(".k2-row-time");
          const deed = box(".k2-row-end");
          return { height: Math.round(row.getBoundingClientRect().height), time, deed };
        }),
      );
      // every row as tall as a row with its time alone (the third: a time, no deed)
      expect(rows.map((row) => row.height)).toEqual(rows.map(() => rows[2]!.height));
      const both = rows[0]!;
      expect(both.time!.right).toBeLessThanOrEqual(both.deed!.left);
      expect(Math.abs(both.time!.top + both.time!.height / 2 - (both.deed!.top + both.deed!.height / 2))).toBeLessThan(4);
      expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
    });
  });
  test("on the phone the deed takes the row under the text, never over the time", async () => {
    await withPage(390, "rows", true, async (page) => {
      const row = page.locator(".k2-list > .k2-row").first();
      const time = (await row.locator(".k2-row-time").boundingBox())!;
      const deed = (await row.locator(".k2-row-end").boundingBox())!;
      expect(deed.y).toBeGreaterThanOrEqual(time.y + time.height - 1);
    });
  });
});

// Filters that are set take a row of their own under the head on every width (Valentin 28.11.); only a toolbar of state
// joins the head's one row from 1080 px of pane. The head's tabs and end stay where the quiet head ("+ Filter" in its
// row) has them, so setting the first filter or removing the last moves nothing in the head, only the list.
describe("filters that are set keep a row of their own", () => {
  const tabs = '.k2-pane > [data-slot="head"] .k2-tabs';
  const block = '.k2-pane > [data-slot="head"]';
  /** The place of the head's main action, found by its words. */
  const primary = (page: Page) =>
    page.evaluate(() => {
      const button = [...document.querySelectorAll<HTMLElement>('.k2-pane > [data-slot="head"] .k2-bar-end .k2-btn')].find((element) =>
        element.textContent?.includes("Ersatzteil"),
      );
      const box = button?.getBoundingClientRect();
      return box ? { x: Math.round(box.x), y: Math.round(box.y) } : null;
    });
  /** Statements of the filters cut by the head block or by their own bar, which a row too low would do. */
  const cut = (page: Page) =>
    page.evaluate(() => {
      const head = document.querySelector('.k2-pane > [data-slot="head"] > .k2-bar')!.getBoundingClientRect();
      const bar = document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"] .k2-fbar')!;
      const own = bar.getBoundingClientRect();
      const statements = [...bar.querySelectorAll<HTMLElement>(".k2-stmt")].map((statement) => statement.getBoundingClientRect());
      return {
        statements: statements.length,
        cut: statements.filter((box) => box.top < Math.max(head.top, own.top) - 0.5 || box.bottom > Math.min(head.bottom, own.bottom) + 0.5)
          .length,
        overflow: bar.scrollHeight > bar.clientHeight + 1,
      };
    });

  for (const live of [false, true])
    for (const width of [1024, 1117, 1191, 1440, 1920])
      test(`at ${width}px the set filters stand under the head, whole, and the head stays (${live ? "hydrated" : "server"})`, async () => {
        let quiet: { tabs: Box | null; primary: { x: number; y: number } | null } | undefined;
        await withPage(width, "filtersQuiet", live, async (page) => {
          quiet = { tabs: await boxOf(page, tabs), primary: await primary(page) };
          // nothing set: "+ Filter" stands in the head's own row
          expect(await page.locator(block).getAttribute("data-block")).toBe("line");
          expect(await linesOf(page)).toBe(1);
        });
        await withPage(width, "filtersSet", live, async (page) => {
          expect(await page.locator(block).getAttribute("data-block")).toBe("");
          const statement = await boxOf(page, '.k2-pane > [data-slot="head"] .k2-stmt');
          // the filters' row lies under the head's row, never beside it
          expect(middle(statement) - middle(await boxOf(page, tabs))).toBeGreaterThan(30);
          expect(await cut(page)).toEqual({ statements: 2, cut: 0, overflow: false });
          expect(await linesOf(page)).toBe(1);
          // the head's tabs and its main action stand where they stood without a filter
          expect(await boxOf(page, tabs)).toEqual(quiet!.tabs);
          expect(await primary(page)).toEqual(quiet!.primary);
          expect((await measureV2Layout(page, { root: "#root" })).problems).toEqual([]);
        });
      });
});
