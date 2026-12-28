import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import type {} from "../../test/v2-bars-room.client";
import { bundleV2Entry } from "../../test/v2-bundle";

// What keeps clear of a floating bar reckons with the height the bar really has, and the bar's buttons stand still
// whatever it counts (test/v2-bars-room.client.tsx), in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";
/** 145 characters, as a server might say it. */
const long =
  "Die Verbindung zum Server wurde unterbrochen, bevor alle Änderungen gespeichert waren. Prüfe dein Netz und versuche es in einem Moment noch mal.";
const reasons = ["", "Verbindung unterbrochen.", long];

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-bars-room.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

type Kind = { bar: "unsaved" | "selection"; foot?: boolean };

const open = async (width: number, kind: Kind, run: (page: Page) => Promise<void>) => {
  const phone = width < 1024;
  const context = await browser.newContext({ viewport: { width, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate(([bar, foot]) => Object.assign(window, { __barKind: bar, __barFoot: foot }), [
      kind.bar,
      kind.foot === true,
    ] as const);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};

const theBar = (kind: Kind) => (kind.bar === "unsaved" ? ".k2-unsaved" : ".k2-selbar");

/** Scrolls everything to its end and says what lies on what; every pair here must stand apart. */
const overlaps = (page: Page, bar: string) =>
  page.evaluate((selector) => {
    for (const scroller of document.querySelectorAll<HTMLElement>("*"))
      if (scroller.scrollHeight > scroller.clientHeight + 1) scroller.scrollTop = scroller.scrollHeight;
    const boxes = Object.entries({
      bar: document.querySelector(selector),
      progress: document.querySelector(".k2-tray"),
      toast: document.querySelector(".k2-toast"),
      "last row": [...document.querySelectorAll("[data-row]")].at(-1),
      foot: document.querySelector("[data-foot-fixed]"),
    }).flatMap(([name, element]) => (element ? [{ name, box: element.getBoundingClientRect() }] : []));
    const found: string[] = [];
    for (const [index, one] of boxes.entries())
      for (const other of boxes.slice(index + 1)) {
        // on a wide screen only the bar has a room of its own: there a pane's foot is the end of the content, over which
        // the floating layers lie, and the toasts rise above the bars alone
        if (
          window.innerWidth >= 1024 &&
          one.name !== "bar" &&
          (other.name === "foot" || (one.name === "progress" && other.name === "toast"))
        )
          continue;
        // the floating layers lie over the list's rows while it scrolls; at its end the last row stands above the bar
        if (other.name === "last row" && one.name !== "bar") continue;
        if (one.name === "last row" && other.name !== "foot") continue;
        const x = Math.min(one.box.right, other.box.right) - Math.max(one.box.left, other.box.left);
        const y = Math.min(one.box.bottom, other.box.bottom) - Math.max(one.box.top, other.box.top);
        if (x > 0.5 && y > 0.5) found.push(`${one.name} / ${other.name}: ${Math.round(x)}×${Math.round(y)}`);
      }
    return { found, seen: boxes.map((one) => one.name) };
  }, bar);

const kinds: Kind[] = [{ bar: "unsaved" }, { bar: "unsaved", foot: true }, { bar: "selection" }];
for (const width of [1440, 390, 320])
  for (const kind of kinds)
    test(`${width} px, ${kind.bar}${kind.foot ? " over a fixed foot" : ""}: progress, toast and last row stand clear of the bar at every height`, async () => {
      for (const reason of reasons)
        await open(width, kind, async (page) => {
          const bar = theBar(kind);
          await page.locator(bar).waitFor();
          if (reason) {
            await page.evaluate((text) => window.__room.fail(text), reason);
            if (kind.bar === "unsaved") await page.locator(bar).getByRole("button", { name: "Speichern" }).click();
            await page.locator(`${bar}[data-failed]`).waitFor();
          }
          await page.evaluate(() => window.__room.toast());
          await page.locator(".k2-toast").waitFor();
          await settled(page);
          await page.waitForTimeout(400);
          const found = await overlaps(page, bar);
          expect({ reason: reason.length, ...found }).toMatchObject({ reason: reason.length, found: [] });
          expect(found.seen).toContain("progress");
        });
    }, 30_000);

/** The bar and its buttons as they stand. */
const standing = (page: Page, bar: string) =>
  page.locator(bar).evaluate((element) => {
    const round = (value: number) => Math.round(value * 10) / 10;
    const box = element.getBoundingClientRect();
    return {
      height: round(box.height),
      buttons: [...element.querySelectorAll<HTMLElement>("button")]
        .filter((button) => button.getClientRects().length > 0 && getComputedStyle(button).visibility !== "hidden")
        .map((button) => [
          button.getAttribute("aria-label") ?? button.textContent,
          ...[button.getBoundingClientRect()].flatMap((at) => [round(at.left), round(at.top)]),
        ]),
      clear: box.left >= 8 && box.right <= window.innerWidth - 8,
    };
  });

for (const width of [1440, 600, 390, 360, 320])
  for (const bar of ["unsaved", "selection"] as const)
    test(`${width} px, ${bar}: the buttons stand still from 1 to 12,345 and the bar keeps clear of both edges`, async () => {
      await open(width, { bar }, async (page) => {
        const selector = theBar({ bar });
        await page.locator(selector).waitFor();
        const found = [];
        for (const count of [1, 9, 99, 100, 999, 1000, 9999, 12345]) {
          await page.evaluate((next) => window.__room.count(next), count);
          await settled(page);
          await page.waitForTimeout(100);
          found.push({ count, ...(await standing(page, selector)) });
        }
        for (const each of found) expect(each).toEqual({ ...found[0]!, count: each.count, clear: true });
        const said = await page.locator(selector).evaluate((element) => element.textContent);
        expect(said).toContain("9999+");
        expect(said).toContain("12.345");
      });
    });

test("a press shows on the main action, darker than under the pointer", async () => {
  await open(1440, { bar: "unsaved" }, async (page) => {
    const save = page.locator(".k2-unsaved").getByRole("button", { name: "Speichern" });
    const ground = async () => {
      await page.waitForTimeout(400);
      // settled: the wait above outlasts the ground's transition
      return save.evaluate((element) => getComputedStyle(element).backgroundColor);
    };
    await save.hover();
    const hovered = await ground();
    await page.mouse.down();
    expect(await ground()).not.toBe(hovered);
    await page.mouse.up();
  });
});

for (const width of [1440, 390])
  test(`${width} px: a failure the page reports shows as the bar's own, without moving a button, until it is stored or discarded`, async () => {
    await open(width, { bar: "unsaved" }, async (page) => {
      const bar = page.locator(".k2-unsaved");
      const why = bar.getByRole("alert");
      const save = bar.locator('[data-variant="primary"]');
      const discard = bar.getByRole("button", { name: "Verwerfen" });
      const right = async (button: typeof save) => {
        const box = (await button.boundingBox())!;
        return [Math.round(box.x + box.width), Math.round(box.y + box.height)];
      };
      await bar.waitFor();
      const before = { save: await right(save), width: (await bar.boundingBox())!.width };
      await page.evaluate(() => window.__room.report("Der Server antwortet nicht."));
      await why.waitFor();
      expect(await why.textContent()).toBe("Nicht gespeichert: Der Server antwortet nicht.");
      expect(await bar.locator(".k2-bars-bad").count()).toBe(1);
      expect(await save.textContent()).toBe("Erneut versuchen");
      await settled(page);
      expect({ save: await right(save), width: (await bar.boundingBox())!.width }).toEqual(before);
      // another change while the reason stands keeps it
      await page.evaluate(() => window.__room.count(2));
      expect(await why.textContent()).toContain("Der Server antwortet nicht.");
      // a try that fails with another, longer reason shows that one, and both buttons stay
      const kept = [await right(discard), await right(save)];
      await page.evaluate((text) => window.__room.fail(text), long);
      await save.click();
      await page.waitForFunction(() => document.querySelector(".k2-unsaved-why")?.textContent?.includes("noch mal"));
      expect([await right(discard), await right(save)]).toEqual(kept);
      // a try that succeeds takes the bar away
      await page.evaluate(() => window.__room.fail(""));
      await save.click();
      await bar.waitFor({ state: "detached" });
      // a failure that comes while the bar is not there brings it failed, with room for the reason
      await page.evaluate(() => {
        window.__room.report("Der Server antwortet nicht.");
        window.__room.count(1);
      });
      await why.waitFor();
      expect((await bar.boundingBox())!.width).toBeGreaterThanOrEqual(Math.min(400, width - 24));
      await discard.click();
      await bar.waitFor({ state: "detached" });
      // and nothing of it comes back with the next change
      await page.evaluate(() => window.__room.count(1));
      await bar.waitFor();
      expect(await why.count()).toBe(0);
    });
  });

// every width a pane may have, so that the ones where the actions only just fit are among them, in one page
test("320 to 1100 px, long words: the selection bar keeps 12 px from both edges and nothing moves or folds as it counts", async () => {
  await open(1100, { bar: "selection" }, async (page) => {
    await page.evaluate(() => Object.assign(window, { __barLong: true }));
    const wrong: string[] = [];
    for (const locale of ["de", "en"] as const) {
      await page.evaluate((next) => window.__room.locale(next), locale);
      for (let width = 320; width <= 1100; width += 20) {
        await page.setViewportSize({ width, height: 800 });
        let first: string | undefined;
        for (const count of [9, 999, 1000, 12345]) {
          await page.evaluate((next) => window.__room.count(next), count);
          await settled(page);
          const found = await page.locator(".k2-selbar").evaluate((bar) => {
            const own = bar.getBoundingClientRect();
            const pane = bar.closest(".k2-pane")!.getBoundingClientRect();
            return {
              left: Math.round((own.left - pane.left) * 10) / 10,
              right: Math.round((pane.right - own.right) * 10) / 10,
              buttons: JSON.stringify(
                [...bar.querySelectorAll("button")]
                  .filter((button) => button.getClientRects().length > 0)
                  .map((button) => Math.round(button.getBoundingClientRect().left)),
              ),
            };
          });
          const at = `${locale} ${width} px, ${count}`;
          if (found.left < 11.5 || found.right < 11.5 || Math.abs(found.left - found.right) > 1)
            wrong.push(`${at}: ${found.left} left, ${found.right} right`);
          first ??= found.buttons;
          if (found.buttons !== first) wrong.push(`${at}: buttons ${found.buttons}, first ${first}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
}, 90_000);
