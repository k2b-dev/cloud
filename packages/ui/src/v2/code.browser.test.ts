import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-code.client";

// Code (test/v2-code.client.tsx): words break only between words and a word stays whole; a wrapped line goes on 2ch
// further in; where the text goes on beyond an edge, that edge says so (`data-more`) and fades; the copy button tells
// its outcome in its own place and to assistive technology, in the inherited locale, and nothing moves.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-code.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (
  width: number,
  run: (page: Page) => Promise<void>,
  lang = "de",
  scheme: "light" | "dark" = "light",
  clock = false,
) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: scheme });
  // the page's timers are the test's: a timer that runs on shows within a stretch of that clock
  if (clock) await page.clock.install();
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style></head><body class="k2-ui${scheme === "dark" ? " dark" : ""}"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** The page's clipboard: one that takes the text (kept in `__copied`), or one that refuses it. */
const clip = (page: Page, fails: boolean) =>
  page.evaluate((fails) => {
    Reflect.set(window, "__copied", "");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (fails) throw new Error("denied");
          Reflect.set(window, "__copied", text);
        },
      },
    });
  }, fails);

/** A clipboard whose copies wait until the test answers them, in order: `__answer(index, ok)`. */
const heldClip = (page: Page) =>
  page.evaluate(() => {
    const waiting: { resolve: () => void; reject: (error: Error) => void }[] = [];
    Reflect.set(window, "__answer", (index: number, ok: boolean) =>
      ok ? waiting[index]?.resolve() : waiting[index]?.reject(new Error("denied")),
    );
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => new Promise<void>((resolve, reject) => waiting.push({ resolve, reject })) },
    });
  });
const answer = (page: Page, index: number, ok: boolean) =>
  page.evaluate(({ index, ok }) => (Reflect.get(window, "__answer") as (index: number, ok: boolean) => void)(index, ok), { index, ok });
const news = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("[data-k2-news]")].map((region) => region.textContent ?? "").join(" | "));

const block = (page: Page, label: string) => page.locator(".k2-codeline", { has: page.locator(`pre[aria-label="${label}"]`) });

for (const width of [1440, 390])
  test(`${width}: words stay whole, a wrapped line goes on further in, and the block stays in its column`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const pane = document.querySelector(".k2-pane")!.getBoundingClientRect();
        const words = [...document.querySelectorAll<HTMLElement>(".k2-codeline-word")];
        const split = words.filter(
          (word) => new Set([...word.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size > 1,
        );
        // each wrapped line: its first line box and its later ones
        const indents = [...document.querySelectorAll<HTMLElement>(".k2-codeline-line")].flatMap((line) => {
          const boxes = [...line.querySelectorAll(".k2-codeline-word")].map((word) => word.getBoundingClientRect());
          const tops = [...new Set(boxes.map((box) => Math.round(box.top)))];
          if (tops.length < 2) return [];
          const left = (top: number) => Math.min(...boxes.filter((box) => Math.round(box.top) === top).map((box) => box.left));
          return [Math.round(left(tops[1]!) - left(tops[0]!))];
        });
        return {
          split: split.map((word) => word.textContent),
          indents,
          inside: [...document.querySelectorAll(".k2-codeline")].every((code) => code.getBoundingClientRect().right <= pane.right + 0.5),
          pageScroll: document.documentElement.scrollWidth > innerWidth,
          // the text of a block is its code as written, line ends included
          text: document.querySelector<HTMLElement>('pre[aria-label="Konfiguration"]')!.textContent,
        };
      });
      expect(found.split).toEqual([]);
      expect(found.inside).toBe(true);
      expect(found.pageScroll).toBe(false);
      expect(found.text?.startsWith('[mail]\nhost = "imap.example.org"\nport = 993\n# a line')).toBe(true);
      // a wrapped line goes on 2ch (16 px in 13 px Geist Mono, its fallback within a pixel or two) further in
      if (width < 1024) expect(found.indents.length).toBeGreaterThan(0);
      for (const indent of found.indents) expect(indent).toBeGreaterThanOrEqual(12);
    });
  });

for (const width of [1440, 390])
  test(`${width}: an edge with more beyond it says so and fades, until its end is in sight`, async () => {
    await withPage(width, async (page) => {
      const more = (label: string) =>
        block(page, label)
          .locator("pre")
          .evaluate((pre) => pre.getAttribute("data-more") ?? "");
      const masked = (label: string) =>
        block(page, label)
          .locator("pre")
          .evaluate((pre) => getComputedStyle(pre).maskImage !== "none");
      expect(await more("Befehl")).toBe("");
      expect(await masked("Befehl")).toBe(false);
      // the address is longer than a phone's line: it scrolls sideways, and the right edge fades
      expect(await more("Befehl mit langer Adresse")).toBe(width < 1024 ? "x" : "");
      // the terminal holds more lines than its rows
      expect(await more("Messfortschritt")).toContain("y");
      expect(await masked("Messfortschritt")).toBe(true);
      await block(page, "Messfortschritt")
        .locator("pre")
        .evaluate((pre) => pre.scrollTo(pre.scrollWidth, pre.scrollHeight));
      await settled(page);
      expect(await more("Messfortschritt")).toBe("");
      expect(await masked("Messfortschritt")).toBe(false);
    });
  });

for (const width of [1440, 390])
  test(`${width}: the copy button tells what came of the copy in its own place, and nothing moves`, async () => {
    await withPage(width, async (page) => {
      const button = block(page, "Befehl").locator(".k2-codeline-copy .k2-btn");
      const box = await block(page, "Befehl").boundingBox();
      await clip(page, false);
      await button.focus();
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said='copied']") !== null);
      expect(await page.evaluate(() => Reflect.get(window, "__copied"))).toBe(
        "bun run dev:cld -- grids export --base 7K4QX --json > export.json",
      );
      expect(await button.getAttribute("aria-label")).toBe("Kopiert");
      expect(await button.getAttribute("title")).toBe("Kopiert");
      await page.waitForFunction(() => document.querySelector("[data-k2-news='polite']")?.textContent?.includes("Kopiert: Befehl"));
      expect(await block(page, "Befehl").boundingBox()).toEqual(box);
      // after two seconds the button is the copy button again
      await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said]") === null, undefined, { timeout: 4000 });
      expect(await button.getAttribute("aria-label")).toBe("Kopieren: Befehl");
      // a copy that fails says so, at once
      await clip(page, true);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said='failed']") !== null);
      expect(await button.getAttribute("aria-label")).toBe("Nicht kopiert");
      await page.waitForFunction(() =>
        document.querySelector("[data-k2-news='assertive']")?.textContent?.includes("Nicht kopiert: Befehl"),
      );
      expect(await block(page, "Befehl").boundingBox()).toEqual(box);
      // the terminal's button copies its command, not its output
      await clip(page, false);
      await block(page, "Messfortschritt").locator(".k2-codeline-copy .k2-btn").click();
      expect(await page.evaluate(() => Reflect.get(window, "__copied"))).toMatch(/^curl -fsSL https:\/\/speedtest\.example\.org/);
      expect(await page.evaluate(() => Reflect.get(window, "__copied"))).not.toContain("ping");
    });
  }, 20_000);

test("the text takes the keys and shows the ring on its block; the words follow the inherited locale", async () => {
  await withPage(
    1440,
    async (page) => {
      await block(page, "Befehl").locator("pre").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await settled(page);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Befehl");
      expect(await block(page, "Befehl").evaluate((code) => getComputedStyle(code).outlineStyle)).toBe("solid");
      // English page, English words
      expect(await block(page, "Befehl").locator(".k2-codeline-copy .k2-btn").getAttribute("aria-label")).toBe("Copy: Befehl");
    },
    "en",
  );
});

test("a terminal stays dark in dark, the block takes the page's quiet ground", async () => {
  for (const scheme of ["light", "dark"] as const)
    await withPage(
      1440,
      async (page) => {
        const grounds = await page.evaluate(() => ({
          terminal: getComputedStyle(document.querySelector(".k2-codeline[data-terminal]")!).backgroundColor,
          code: getComputedStyle(document.querySelector(".k2-codeline:not([data-terminal])")!).backgroundColor,
        }));
        expect(grounds.terminal).toBe("rgb(15, 17, 21)");
        expect(grounds.code).not.toBe(grounds.terminal);
      },
      "de",
      scheme,
    );
});

test("the text of a block is its code to the last sign: empty lines and a closing line end, nothing added", async () => {
  await withPage(390, async (page) => {
    const found = await block(page, "Leerzeilen")
      .locator("pre")
      .evaluate((pre) => ({
        text: pre.textContent,
        heights: [...pre.querySelectorAll(".k2-codeline-line")].map((line) => Math.round(line.getBoundingClientRect().height)),
      }));
    expect(found.text).toBe("erste\n\ndritte\n");
    // the empty line keeps its height; the closing line end draws no line of its own
    expect(found.heights).toEqual([20, 20, 20, 0]);
  });
});

test("a copy that answers after its block went away says nothing, and only the latest of two copies answers", async () => {
  await withPage(1440, async (page) => {
    const copy = () => block(page, "Wechselnd").locator(".k2-codeline-copy .k2-btn").click();
    // two copies at once: the first answers last and fails, the second answers first and works
    await heldClip(page);
    await copy();
    await copy();
    await answer(page, 1, true);
    await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said='copied']") !== null);
    await answer(page, 0, false);
    await settled(page);
    expect(await block(page, "Wechselnd").locator(".k2-codeline-copy").getAttribute("data-said")).toBe("copied");
    expect(await page.evaluate(() => window.__codeCopies)).toEqual([true]);
    expect(await news(page)).not.toContain("Nicht kopiert");
    // a copy whose block is gone before it answers: no word, no state, no error
    await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said]") === null, undefined, { timeout: 4000 });
    // the news of the copy before has been said; the page's regions start empty for this one
    await page.evaluate(() => {
      for (const region of document.querySelectorAll("[data-k2-news]")) region.textContent = "";
    });
    await copy();
    await page.evaluate(() => window.__codeShown(false));
    await answer(page, 2, true);
    await settled(page);
    expect(await page.evaluate(() => window.__codeCopies)).toEqual([true]);
    expect(await news(page)).not.toContain("Kopiert: Wechselnd");
  });
}, 15_000);

/** The contrast of two colours as the page paints them. */
const contrast = (page: Page, one: string, two: string) =>
  page.evaluate(
    ({ one, two }) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const luminance = ([r, g, b]: number[]) =>
        [r!, g!, b!]
          .map((value) => value / 255)
          .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
      const [a, b] = [luminance(rgb(one)), luminance(rgb(two))].sort((x, y) => y - x);
      return (a! + 0.05) / (b! + 0.05);
    },
    { one, two },
  );

test("the terminal's copy button reads on its dark ground in every state, light and dark", async () => {
  for (const scheme of ["light", "dark"] as const)
    await withPage(
      1440,
      async (page) => {
        const button = block(page, "Messfortschritt").locator(".k2-codeline-copy .k2-btn");
        const look = () =>
          button.evaluate((control) => {
            const style = getComputedStyle(control);
            const ground =
              style.backgroundColor === "rgba(0, 0, 0, 0)"
                ? getComputedStyle(control.closest(".k2-codeline")!).backgroundColor
                : style.backgroundColor;
            return { ink: style.color, ground };
          });
        const readable = async (state: string) => {
          const { ink, ground } = await look();
          expect({ state, readable: (await contrast(page, ink, ground)) >= 4.5 }).toEqual({ state, readable: true });
        };
        await readable("still");
        await button.hover();
        await settled(page);
        await readable("hover");
        await page.keyboard.press("Tab");
        await button.focus();
        await settled(page);
        await readable("focus");
        await clip(page, false);
        await button.click();
        await page.waitForFunction(() => document.querySelectorAll(".k2-codeline-copy[data-said='copied']").length > 0);
        await readable("copied");
        await page.waitForFunction(() => document.querySelector(".k2-codeline-copy[data-said]") === null, undefined, { timeout: 4000 });
        await clip(page, true);
        await button.click();
        await page.waitForFunction(() => document.querySelectorAll(".k2-codeline-copy[data-said='failed']").length > 0);
        await readable("failed");
      },
      "de",
      scheme,
    );
}, 30_000);

test("an empty code keeps one line, and its button stands inside the block", async () => {
  await withPage(390, async (page) => {
    const found = await block(page, "Leer").evaluate((code) => {
      const box = code.getBoundingClientRect();
      const line = code.querySelector(".k2-codeline-line")!.getBoundingClientRect();
      const button = code.querySelector(".k2-codeline-copy .k2-btn")!.getBoundingClientRect();
      return {
        line: Math.round(line.height),
        inside: button.top >= box.top - 0.5 && button.bottom <= box.bottom + 0.5,
        text: code.querySelector("pre")!.textContent,
      };
    });
    expect(found).toEqual({ line: 20, inside: true, text: "" });
  });
});

test("a block that goes away in its own answer to a copy says nothing more and keeps nothing running", async () => {
  await withPage(
    1440,
    async (page) => {
      await page.evaluate(() => {
        window.__codeTakeAway = true;
        for (const region of document.querySelectorAll("[data-k2-news]")) region.textContent = "";
      });
      await clip(page, false);
      await block(page, "Wechselnd").locator(".k2-codeline-copy .k2-btn").click();
      await block(page, "Wechselnd").waitFor({ state: "detached" });
      // past the two seconds of "Kopiert" and the burst of the page's news: nothing runs on, nothing is said
      await page.clock.runFor(3_000);
      expect(await page.evaluate(() => window.__codeCopies)).toEqual([true]);
      expect(await news(page)).not.toContain("Wechselnd");
    },
    "de",
    "light",
    true,
  );
}, 15_000);
