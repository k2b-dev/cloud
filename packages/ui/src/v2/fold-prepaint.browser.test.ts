import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-fold-prepaint.client";
import type { Scene } from "../../test/v2-fold-prepaint.fixture";
import { foldScript } from "./fold-prepaint";

// The page's script folds every head before the first paint (fold-prepaint.ts); the live heads then take over
// (`Bar`, `Tabs`). What a person sees and holds on the server's page stays as the page comes alive (RV5921e): the
// control that has the focus keeps it, a count that gains a figure keeps the room it was drawn in, and a font that
// arrives after the script ran folds the heads again before they come alive.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fontFile = (weight: number) =>
  readFileSync(resolve(import.meta.dir, `../../node_modules/@fontsource/onest/files/onest-latin-${weight}-normal.woff2`));
const weights = [400, 500, 600];
const inline = weights
  .map(
    (weight) =>
      `@font-face { font-family: "Onest"; font-weight: ${weight}; src: url(data:font/woff2;base64,${fontFile(weight).toString("base64")}) format("woff2"); }`,
  )
  .join(" ");
// the same fonts from an address that answers only once the test lets it, as a page whose fonts are not at hand yet
// (font-display: swap)
const fontHost = "https://k2-fonts.test";
const late = weights
  .map(
    (weight) =>
      `@font-face { font-family: "Onest"; font-weight: ${weight}; font-display: swap; src: url(${fontHost}/onest-${weight}.woff2) format("woff2"); }`,
  )
  .join(" ");
const testCss =
  "html, body { margin: 0; } .case { position: relative; height: 160px; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let render: (scene: Scene) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-fold-prepaint-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-fold-prepaint.server.tsx", "ssr"));
  ({ render } = await import(serverFile));
  [client, browser] = await Promise.all([bundleV2Entry("v2-fold-prepaint.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/**
 * The server's page in the browser, its script run where it stands; the fonts at hand first, or held back until the
 * test calls `fonts()`, so the script's first fold is surely in the fallback font.
 */
const serverPage = async (scene: Scene, fonts: "inline" | "late", before?: (page: Page) => Promise<void>) => {
  const server = render(scene);
  const page = await browser.newPage({ viewport: { width: Math.max(...scene.widths) + 40, height: 900 } });
  page.setDefaultTimeout(10_000);
  const errors = pageErrors(page);
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  if (fonts === "late")
    await page.route(`${fontHost}/**`, async (route) => {
      const weight = Number(/onest-(\d+)/.exec(route.request().url())?.[1]);
      await held;
      await route.fulfill({
        status: 200,
        contentType: "font/woff2",
        body: fontFile(weight),
        headers: { "access-control-allow-origin": "*" },
      });
    });
  await page.setContent(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${server.script}<script>${foldScript}</script><style>${fonts === "inline" ? inline : late}</style><style>${css}</style><style>${testCss}</style></head><body class="k2-ui" data-k2-host-navigation><div id="root"></div></body></html>`,
  );
  if (fonts === "inline")
    await page.evaluate(() => Promise.all(["400 14px", "500 14px", "600 14px"].map((font) => document.fonts.load(`${font} Onest`))));
  await before?.(page);
  await page.evaluate((html) => {
    const root = document.getElementById("root")!;
    const range = document.createRange();
    range.selectNodeContents(root);
    root.append(range.createContextualFragment(html));
  }, server.html);
  /** Lets the held fonts answer and waits until they drew their words. */
  const release = async () => {
    answer();
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await page.evaluate(() => document.fonts.check("500 14px Onest"))).toBe(true);
  };
  return { page, errors, release };
};

const hydrate = async (page: Page, scene: Scene) => {
  await page.evaluate((scene) => {
    window.__k2Scene = scene;
  }, scene);
  await page.addScriptTag({ content: client });
  await page.waitForFunction(() => window.__k2Hydrated === true);
  await settled(page);
};

/**
 * Each case's head (the `at`-th in it): every control in sight (shown and not cut away whole by a box that clips it)
 * with its words and place.
 */
const heads = (page: Page, at = 0) =>
  page.evaluate(
    (at) =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>(".case")].map((box) => {
          const from = box.getBoundingClientRect().left;
          const head = box.querySelectorAll<HTMLElement>('[data-slot="head"] > .k2-bar')[at]!;
          const inSight = (element: HTMLElement) => {
            const own = element.getBoundingClientRect();
            if (!element.checkVisibility({ visibilityProperty: true }) || own.width < 1) return false;
            for (let around = element.parentElement; around && around !== box; around = around.parentElement) {
              const clip = getComputedStyle(around);
              if (clip.overflowX === "visible" && clip.overflowY === "visible") continue;
              const edge = around.getBoundingClientRect();
              if (Math.min(own.right, edge.right) - Math.max(own.left, edge.left) < 1) return false;
              if (Math.min(own.bottom, edge.bottom) - Math.max(own.top, edge.top) < 1) return false;
            }
            return true;
          };
          const controls = [...head.querySelectorAll<HTMLElement>(".k2-tab, .k2-btn")].filter(inSight).map((control) => {
            const own = control.getBoundingClientRect();
            const name = (control.getAttribute("aria-label") || control.textContent || "").replace(/\s+/g, " ").trim();
            return `${name} ${Math.round(own.left - from)}+${Math.round(own.width)}`;
          });
          return [box.dataset.case ?? "", controls];
        }),
      ),
    at,
  );

/** The marks the script wrote on each case's `at`-th head: the tabs it hid, the counts it wrote, the parts it folded. */
const marks = (page: Page, at: number) =>
  page.evaluate(
    (at) =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>(".case")].map((box) => {
          const head = box.querySelectorAll<HTMLElement>('[data-slot="head"] > .k2-bar')[at]!;
          const name = (part: Element) => (part.getAttribute("aria-label") || part.textContent || "").replace(/\s+/g, " ").trim();
          return [
            box.dataset.case ?? "",
            [
              ...[...head.querySelectorAll(".k2-tab[data-overflow]")].map((tab) => `hidden ${name(tab)}`),
              ...[...head.querySelectorAll(".k2-tab-count")].map((count) => `count ${count.textContent}`),
              ...[...head.querySelectorAll("[data-k2-folded]")].map((part) => `folded ${name(part)}`),
            ],
          ];
        }),
      ),
    at,
  );

/** The widths at which two folds of the same head differ, each with both. */
const differ = (one: Record<string, string[]>, other: Record<string, string[]>) =>
  Object.keys(one)
    .filter((width) => JSON.stringify(one[width]) !== JSON.stringify(other[width]))
    .map((width) => `${width}: ${one[width]!.join(", ")} → ${other[width]!.join(", ")}`);

test("a views' own menu tab whose count gains a figure as tabs hide (+8 to +10 and more) stands where the server's page drew it", async () => {
  const scene: Scene = { scene: "views", widths: Array.from({ length: 31 }, (_, step) => 330 + 10 * step) };
  const { page, errors } = await serverPage(scene, "inline");
  try {
    // settled: the server's page before it is alive is the subject
    const sent = await heads(page);
    await hydrate(page, scene);
    const live = await heads(page);
    const counts = Object.values(sent).flatMap((head) => head.filter((control) => control.startsWith("Weitere")));
    // the probe crosses the figure: some widths show a count of one figure after "+", some of two
    expect({
      one: counts.some((count) => /^Weitere\s?\+\d\s/.test(count)),
      two: counts.some((count) => /^Weitere\s?\+\d\d\s/.test(count)),
    }).toEqual({
      one: true,
      two: true,
    });
    const moved = Object.keys(sent).filter((width) => JSON.stringify(sent[width]) !== JSON.stringify(live[width]));
    expect(moved.map((width) => `${width}: ${sent[width]!.join(", ")} → ${live[width]!.join(", ")}`)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

// the focus a person put on the server's page before it came alive: "Mehr" of the Space head beside its item (a list
// pane of 600 px), and the bar's own "…" of a head whose end folds its buttons
for (const [what, scene, target] of [
  ['"Mehr"', { scene: "space", widths: [1452] }, ".k2-tab[data-k2-more]:not([hidden])"],
  ['the bar\'s own "…"', { scene: "views", widths: [330] }, ".k2-bar-fold:not([hidden]) .k2-btn"],
] as const)
  test(`${what} that holds the focus as the page comes alive keeps it`, async () => {
    const { page, errors } = await serverPage(scene, "inline");
    try {
      // settled: the server's page before it is alive is the subject: a reader's focus put in it then
      const found = await page.evaluate((target) => {
        const control = document.querySelector<HTMLElement>(target);
        if (!control || control.getClientRects().length === 0) return false;
        control.focus();
        (window as unknown as { __held: Element | null }).__held = document.activeElement;
        return document.activeElement === control;
      }, target);
      expect({ what, found }).toEqual({ what, found: true });
      await hydrate(page, scene);
      expect(
        await page.evaluate((target) => {
          const held = (window as unknown as { __held: Element | null }).__held;
          return { same: document.activeElement === held, shown: held?.matches(target) === true };
        }, target),
      ).toEqual({ same: true, shown: true });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a font that arrives after the page's script ran folds the heads again before they come alive", async () => {
  const scene: Scene = { scene: "space", widths: [1252, 1352, 1452, 1552, 1652] };
  const { page, errors, release } = await serverPage(scene, "late");
  try {
    // settled: the server's page before it is alive is the subject: its first fold, in the fallback font
    const first = await heads(page);
    // none of the fonts is there yet (WebKit answers `check` with true while they load)
    expect(await page.evaluate(() => [...document.fonts].filter((face) => face.status === "loaded").length)).toBe(0);
    await release();
    // settled: the server's page before it is alive is the subject, once its script folded again for the font
    const sent = await heads(page);
    // the font moved the heads: the first fold was the fallback's
    expect(differ(first, sent).length).toBeGreaterThan(0);
    await hydrate(page, scene);
    const live = await heads(page);
    expect(differ(sent, live)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a head that came alive folds itself, and a head beside it still folds again for a late font", async () => {
  const scene: Scene = { scene: "two", widths: Array.from({ length: 61 }, (_, step) => 700 + 10 * step) };
  const at = await serverPage(scene, "inline");
  // settled: the server's page before it is alive is the subject: both heads as the script folds them in the font
  const settledFold = [await heads(at.page, 0), await heads(at.page, 1)];
  const { page, errors, release } = await serverPage(scene, "late");
  try {
    // settled: the server's page before it is alive is the subject: its first fold, in the fallback font
    const first = [await heads(page, 0), await heads(page, 1)];
    // the font changes what the list's head holds: a fold in it marks other tabs and parts than the fallback's
    const firstMarks = await marks(page, 0);
    expect(differ(firstMarks, await marks(at.page, 0)).length).toBeGreaterThan(0);
    expect(differ(first[1]!, settledFold[1]!).length).toBeGreaterThan(0);
    // the list's head comes alive alone, as a head in an island of its own does; the script leaves it from then on
    await page.evaluate(() => {
      for (const box of document.querySelectorAll(".case"))
        box.querySelector('[data-slot="head"] > .k2-bar')!.dispatchEvent(new Event("k2-alive", { bubbles: true }));
    });
    await release();
    // the script leaves the live head's marks as they were (its own code folds it now), and folds the other in the font
    const after = await marks(page, 0);
    // settled: the server's page before it is alive is the subject, once its script folded again for the font
    const other = await heads(page, 1);
    expect(differ(firstMarks, after)).toEqual([]);
    expect(differ(settledFold[1]!, other)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await at.page.close();
  }
}, 60_000);

test("a workspace that leaves the page before it comes alive lets go of the window's fonts and its size", async () => {
  const scene: Scene = { scene: "views", widths: [480] };
  const { page, errors } = await serverPage(scene, "inline", (page) =>
    page.evaluate(() => {
      const counts = { fonts: 0, observers: 0 };
      Object.assign(window, { __k2Let: counts });
      const remove = document.fonts.removeEventListener.bind(document.fonts);
      document.fonts.removeEventListener = (type: string, ...rest: [EventListenerOrEventListenerObject]) => {
        if (type === "loading") counts.fonts += 1;
        remove(type, ...rest);
      };
      const disconnect = ResizeObserver.prototype.disconnect;
      ResizeObserver.prototype.disconnect = function (this: ResizeObserver) {
        counts.observers += 1;
        disconnect.call(this);
      };
    }),
  );
  try {
    const letGo = () => page.evaluate(() => (window as unknown as { __k2Let: { fonts: number; observers: number } }).__k2Let);
    expect(await letGo()).toEqual({ fonts: 0, observers: 0 });
    // an island's error fallback takes the workspace's place
    await page.evaluate(() => document.querySelector(".case [data-k2-workspace]")!.remove());
    await page.waitForFunction(() => (window as unknown as { __k2Let: { fonts: number } }).__k2Let.fonts > 0);
    expect(await letGo()).toEqual({ fonts: 1, observers: 1 });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);
